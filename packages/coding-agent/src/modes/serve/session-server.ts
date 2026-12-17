/**
 * The server half of attach: one client, a handshake, a snapshot of the session as it now stands,
 * then the session's own events with the answers to the client's commands in between.
 *
 * Records are numbered here and nowhere else, so a client can tell a gap from a repeated snapshot.
 */
import {
	type ClientCapability,
	type Command,
	type HelloRecord,
	PROTOCOL_VERSION,
	parseClientLine,
	type ServerByeRecord,
	type ServerRecord,
	type ServerRecordDraft,
	serializeServerRecord,
} from "@earendil-works/pi-protocol";
import { APP_TITLE } from "../../config.ts";
import type { AgentSessionEvent } from "../../core/agent-session.ts";
import type { AgentSessionRuntime } from "../../core/agent-session-runtime.ts";
import { type BlobStore, defaultBlobStore } from "../../core/blob-store.ts";
import type { ExtensionError } from "../../core/extensions/index.ts";
import { writeDiagnosticsToStderr } from "../diagnostics-stderr.ts";
import { ServerAuth } from "./auth.ts";
import { type CommandContext, dispatchCommand } from "./command-handler.ts";
import { createServerExtensionUI, type ServerExtensionUI } from "./extension-ui.ts";
import { InFlightTracker } from "./inflight.ts";
import { liveNotices } from "./notices.ts";
import { buildSessionState } from "./snapshot.ts";
import type { SessionTransport } from "./transport.ts";
import { toWireEvent } from "./wire-events.ts";

export interface SessionServerOptions {
	/** The session this process runs; a switch or fork replaces its session and rebinds the server. */
	runtimeHost: AgentSessionRuntime;
	server: { name: string; version: string };
	/** Defaults to the protocol this package speaks. */
	protocolVersion?: number;
	/** Defaults to the store the session manager persists images in. */
	blobs?: BlobStore;
	/** Called once when the client's shutdown took effect; the host stops the process. */
	onClientShutdown?: () => void;
}

type ByeReason = ServerByeRecord["reason"];

export class SessionServer {
	private readonly runtimeHost: AgentSessionRuntime;
	private readonly server: { name: string; version: string };
	private readonly protocolVersion: number;
	private readonly blobs: BlobStore;
	private readonly onClientShutdown: (() => void) | undefined;
	private readonly trackedWork = new Set<Promise<unknown>>();
	private inFlight = new InFlightTracker();
	private extensionUI: ServerExtensionUI | undefined;
	private readonly auth = new ServerAuth({ emit: (record) => this.emit(record) });
	private clientCapabilities: readonly ClientCapability[] = [];
	private transport: SessionTransport | undefined;
	private unsubscribe: (() => void) | undefined;
	private seqCounter = 0;
	private established = false;
	private snapshotSent = false;
	private shutdownRequested = false;
	private closed = false;
	private closing: Promise<void> | undefined;
	private bound = false;
	private sending: Promise<void> = Promise.resolve();

	constructor(options: SessionServerOptions) {
		this.runtimeHost = options.runtimeHost;
		this.server = options.server;
		this.protocolVersion = options.protocolVersion ?? PROTOCOL_VERSION;
		this.blobs = options.blobs ?? defaultBlobStore();
		this.onClientShutdown = options.onClientShutdown;
		this.runtimeHost.setRebindSession(async () => this.rebind());
	}

	/** The sequence number of the last record sent; the next record gets one more. */
	get seq(): number {
		return this.seqCounter;
	}

	/** Accepts one client. A client that attaches while another is attached is told the server is busy. */
	attach(transport: SessionTransport): boolean {
		// A closed server has no session left to snapshot.
		if (this.closed) return false;
		if (this.transport) {
			// This client never saw a welcome, but sequence numbers are process-wide: its bye takes one.
			const bye = serializeServerRecord({ type: "bye", seq: ++this.seqCounter, reason: "busy" });
			void transport.send(bye).then(
				() => transport.close("busy"),
				() => transport.close("busy"),
			);
			return false;
		}
		this.transport = transport;
		return true;
	}

	/**
	 * Forgets a client that went away: it gets a fresh welcome and snapshot when it attaches again.
	 * The session subscription and the in-flight tracker stay: they describe the session, not the
	 * client, so a reconnect's snapshot still carries the partial answer and running tools.
	 */
	detach(transport: SessionTransport): void {
		if (this.transport !== transport) return;
		this.transport = undefined;
		this.established = false;
		this.snapshotSent = false;
		this.auth.cancelAll();
	}

	/** Routes one line from the attached client. */
	receive(line: string): void {
		const parsed = parseClientLine(line);
		if (!parsed.ok) {
			this.close("error", parsed.error.message);
			return;
		}

		if (parsed.record.type !== "hello" && !this.established) {
			void this.close("error", "the first record on a connection must be a hello");
			return;
		}

		switch (parsed.record.type) {
			case "hello":
				this.handleHello(parsed.record);
				return;
			case "command":
				this.track(this.handleCommand(parsed.record.id, parsed.record.command));
				return;
			case "extension_ui_response":
				this.extensionUI?.resolve(parsed.record.id, parsed.record.response);
				return;
			case "auth_response":
				this.auth.respond(parsed.record.loginId, parsed.record.promptId, parsed.record.response);
				return;
			case "auth_cancel":
				this.auth.cancel(parsed.record.loginId);
				return;
			case "bye": {
				const transport = this.transport;
				if (!transport) return;
				if (parsed.record.reason === "shutdown") {
					void this.close("shutdown", "the client said goodbye").then(() => this.onClientShutdown?.());
				} else {
					// The client leaves; this process keeps its session for the next attach.
					this.detach(transport);
					transport.close("detach");
				}
				return;
			}
		}
	}

	/** Ends the connection: the client gets a bye when it can still take one, then the transport closes. */
	async dispose(reason: ByeReason = "shutdown"): Promise<void> {
		this.unsubscribe?.();
		this.unsubscribe = undefined;
		this.auth.cancelAll();
		await this.close(reason);
	}

	/** Keeps shutdown waiting for work that is still being handled. */
	private track(work: Promise<unknown>): void {
		this.trackedWork.add(work);
		const forget = () => {
			this.trackedWork.delete(work);
			this.maybeShutdown();
		};
		void work.then(forget, forget);
	}

	/**
	 * Closes once an extension's shutdown request can be honored: the session is idle and no command
	 * is being handled. Each of those ending calls this again.
	 */
	private maybeShutdown(): void {
		if (!this.shutdownRequested || this.closed) return;
		if (this.trackedWork.size > 0) return;
		if (!this.runtimeHost.session.isIdle) return;
		void this.close("shutdown");
	}

	private handleHello(record: HelloRecord): void {
		// A second hello would restart the stream under a client that already has one.
		if (this.established) return;
		if (record.protocolVersion !== this.protocolVersion) {
			void this.close(
				"protocol-mismatch",
				`this server speaks protocol version ${this.protocolVersion}; the client sent ${record.protocolVersion}`,
			);
			return;
		}

		this.established = true;
		this.clientCapabilities = record.capabilities;
		this.extensionUI = createServerExtensionUI({
			send: (id, request) => this.emit({ type: "extension_ui_request", id, request }),
			hasClient: () => this.transport !== undefined && this.clientCapabilities.includes("extension-ui"),
		});
		const session = this.runtimeHost.session;
		this.emit({
			type: "welcome",
			protocolVersion: this.protocolVersion,
			server: this.server,
			appTitle: APP_TITLE,
			session: { id: session.sessionId, cwd: session.sessionManager.getCwd(), name: session.sessionName },
			blobsDir: this.blobs.dir,
			capabilities: ["bash", "extension-ui", "auth"],
		});
		// Subscribe before the snapshot so no event can slip between the two; events that arrive
		// while the snapshot is being built are queued behind it and replayed as deltas.
		if (!this.bound) this.subscribeSession();
		// Everything queued before this point is already applied to the session, so the snapshot below
		// carries it; replaying the events would duplicate entries and follow newer state with older
		// deltas. Events that arrive while no snapshot has been sent are dropped for that reason.
		this.emit({ type: "state_snapshot", state: this.buildState() });
		this.snapshotSent = true;
		// Extension startup rings session_start handlers, which may append entries or ask for UI; both
		// belong after the snapshot, never before it or duplicated inside it.
		if (!this.bound) {
			this.bound = true;
			this.bindExtensions();
		}
	}

	private async handleCommand(id: string, command: Command): Promise<void> {
		let outcome: Awaited<ReturnType<typeof dispatchCommand>>;
		try {
			outcome = await dispatchCommand(this.commandContext(), command);
		} catch (error) {
			// A command whose handler throws still owes its client an answer.
			this.emit({
				type: "response",
				id,
				command: command.type,
				success: false,
				error: error instanceof Error ? error.message : String(error),
			});
			return;
		}
		switch (outcome.kind) {
			case "reply":
				this.emit({ type: "response", id, command: command.type, success: true, data: outcome.data });
				if (
					command.type === "reload" ||
					command.type === "navigate_tree" ||
					(command.type === "set_setting" && command.change.key === "notice")
				) {
					this.refreshState();
				}
				return;
			case "reply-later": {
				const reply = await outcome.reply;
				if (reply.error === undefined) {
					this.emit({ type: "response", id, command: command.type, success: true, data: reply.data });
				} else {
					this.emit({ type: "response", id, command: command.type, success: false, error: reply.error });
				}
				return;
			}
			case "error":
				this.emit({ type: "response", id, command: command.type, success: false, error: outcome.error });
				return;
			case "unknown":
				this.emit({
					type: "response",
					id,
					command: command.type,
					success: false,
					error: `Unknown command: ${outcome.type}`,
				});
				return;
		}
	}

	/** Sends the state a command changed beyond its own response to an attached client. */
	private refreshState(): void {
		if (!this.snapshotSent) return;
		this.emit({ type: "state_snapshot", state: this.buildState() });
	}

	private commandContext(): CommandContext {
		return {
			runtimeHost: this.runtimeHost,
			getSession: () => this.runtimeHost.session,
			// Background work from a command (a prompt's run) is not command handling: shutdown waits for
			// it through `session.isIdle`, and a prompt's promise may outlive the exit decision.
			trackWork: (work) => {
				void work.catch(() => {});
			},
			...(this.clientCapabilities.includes("auth") ? { auth: this.auth } : {}),
		};
	}

	/** Follows a session that a switch or fork installed, and re-sends the snapshot its client now needs. */
	private rebind(): void {
		this.bound = true;
		this.subscribeSession();
		if (this.snapshotSent) this.emit({ type: "state_snapshot", state: this.buildState() });
		// After the snapshot, like the first handshake: a synchronous session_start may append entries or
		// ask for UI, and both belong after the state the client is given.
		this.bindExtensions();
		// stderr, never stdout: stdout carries the protocol. A replacement session's problem must still be
		// reported after the startup ones, once.
		writeDiagnosticsToStderr(this.runtimeHost.takeUnreportedDiagnostics());
	}

	private subscribeSession(): void {
		this.unsubscribe?.();
		this.inFlight = new InFlightTracker();
		const session = this.runtimeHost.session;
		this.unsubscribe = session.subscribe(this.onSessionEvent);
	}

	/** Binds this server's UI and command hooks to the current session, which may be a replacement. */
	private bindExtensions(): void {
		const session = this.runtimeHost.session;
		void session.bindExtensions({
			uiContext: this.extensionUI?.uiContext,
			mode: "server",
			commandContextActions: {
				waitForIdle: () => session.waitForIdle(),
				newSession: (options) => this.runtimeHost.newSession(options),
				fork: async (entryId, forkOptions) => {
					const result = await this.runtimeHost.fork(entryId, forkOptions);
					return { cancelled: result.cancelled };
				},
				navigateTree: async (targetId, options) => {
					const result = await session.navigateTree(targetId, {
						summarize: options?.summarize,
						customInstructions: options?.customInstructions,
						replaceInstructions: options?.replaceInstructions,
						label: options?.label,
					});
					return { cancelled: result.cancelled };
				},
				switchSession: (sessionPath, options) => this.runtimeHost.switchSession(sessionPath, options),
				reload: () => session.reload(),
			},
			shutdownHandler: () => {
				this.shutdownRequested = true;
				// Deferred: a command arriving in the same tick must still be handled before the exit.
				setImmediate(() => this.maybeShutdown());
			},
			onError: (error: ExtensionError) => this.emit({ type: "extension_error", ...error }),
		});
	}

	private buildState(): ReturnType<typeof buildSessionState> {
		return buildSessionState(this.runtimeHost.session, this.inFlight, this.blobs);
	}

	private onSessionEvent = (event: AgentSessionEvent): void => {
		// The tracker describes the session even while no client is attached (a reconnect's snapshot
		// needs it); records describe a stream and are only built while one exists.
		this.inFlight.observe(event);
		if (!this.transport) {
			if (event.type === "agent_settled") this.maybeShutdown();
			return;
		}
		const wire = toWireEvent(event, this.blobs);
		if (!wire) return;
		// Before the snapshot the event's effect is already part of what the snapshot will say.
		if (this.snapshotSent) {
			this.emit({ type: "event", event: wire });
			const session = this.runtimeHost.session;
			for (const notice of liveNotices(session, event)) {
				this.emit({
					type: "event",
					event: {
						type: "entry_appended",
						entry: {
							id: notice.entryId,
							parentId: null,
							timestamp: notice.timestamp,
							type: "notice",
							notice: notice.notice,
						},
					},
				});
			}
		}
		if (event.type === "agent_settled") this.maybeShutdown();
	};

	/** Sends a record while the stream is open; nothing follows the bye. */
	private emit(draft: ServerRecordDraft): void {
		if (this.closed) return;
		this.enqueue(draft);
	}

	/** Sends a record as soon as the previous one has been taken, so seq order is wire order. */
	private enqueue(draft: ServerRecordDraft): void {
		const transport = this.transport;
		if (!transport) return;
		// The draft's tag selects its record shape; seq is the one field this counter owns.
		const record = { ...draft, seq: ++this.seqCounter } as ServerRecord;
		const line = serializeServerRecord(record);
		// One failed send must not stop the queue: later records still have a client to reach.
		this.sending = this.sending.then(() => transport.send(line).catch(() => {}));
	}

	/** Emits the bye, waits for everything queued before it, and only then closes the pipe. */
	private close(reason: ByeReason, message?: string): Promise<void> {
		if (this.closing) return this.closing;
		this.closed = true;
		this.closing = this.finishClose(reason, message);
		return this.closing;
	}

	private async finishClose(reason: ByeReason, message?: string): Promise<void> {
		const transport = this.transport;
		if (!transport) return;
		this.enqueue({ type: "bye", reason, message });
		await this.sending;
		transport.close(reason);
		this.transport = undefined;
	}
}
