/**
 * The socket side of an attach: dials a session server, speaks protocol v1, and keeps the folded state current.
 */
import { createConnection, type Socket } from "node:net";
import type {
	Command,
	ExtensionUIResponse,
	ResponseRecord,
	ServerByeRecord,
	ServerRecord,
	SessionState,
	WireAuthPromptResponse,
} from "@earendil-works/pi-protocol";
import { PROTOCOL_VERSION } from "@earendil-works/pi-protocol";
import { applyServerRecord, type RenderState, stateFromSnapshot } from "./state.ts";

/** What a client says about itself in the handshake. */
export interface ClientIdentity {
	name: string;
	version: string;
}

/** How long a `request` waits for the server's response before giving up. */
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

export interface RequestOptions {
	/** Milliseconds before the request times out; 0 or less waits indefinitely. */
	timeoutMs?: number;
}

export interface AttachClientOptions {
	socketPath: string;
	client: ClientIdentity;
}

/** Why the connection ended, as far as the client can tell. */
export interface AttachClose {
	/** Present when the server closed the connection with a bye record. */
	bye?: ServerByeRecord;
	/** Present when the connection failed or broke instead of closing cleanly. */
	error?: Error;
}

/**
 * One connection to one session. `connect` resolves once the welcome and the snapshot agree on a protocol
 * version and leaves the client streaming; `close` asks the server to detach.
 */
export class AttachClient {
	private readonly options: AttachClientOptions;
	private socket?: Socket;
	private buffer = "";
	private state?: RenderState;
	private readonly recordListeners = new Set<(record: ServerRecord) => void>();
	private readonly stateListeners = new Set<(state: RenderState) => void>();
	private readonly closeListeners = new Set<(close: AttachClose) => void>();
	private sawWelcome = false;
	private settled = false;
	private closeReason?: AttachClose;
	private notified = false;
	private commandCount = 0;
	private readonly pendingRequests = new Map<
		string,
		{
			resolve: (record: ResponseRecord) => void;
			reject: (error: Error) => void;
			timer?: ReturnType<typeof setTimeout>;
		}
	>();

	constructor(options: AttachClientOptions) {
		this.options = options;
	}

	/** The state as it stands after the last applied record. */
	get current(): RenderState | undefined {
		return this.state;
	}

	/** Dials, shakes hands, and returns the state the snapshot described. */
	connect(): Promise<RenderState> {
		return new Promise<RenderState>((resolve, reject) => {
			const socket = createConnection(this.options.socketPath);
			this.socket = socket;
			socket.setEncoding("utf8");
			socket.on("data", (chunk: string) => this.receive(chunk, resolve, reject));
			socket.on("error", (error: Error) => {
				this.finish({ error });
				reject(error);
			});
			socket.on("close", () => this.finish(this.closeReason ?? {}));
			socket.once("connect", () => {
				this.write({
					type: "hello",
					protocolVersion: PROTOCOL_VERSION,
					client: this.options.client,
					capabilities: ["auth", "extension-ui", "terminal"],
				});
			});
		});
	}

	/** Sends one command; the id is echoed in the response record. */
	send(command: Command, id = `c${++this.commandCount}`): void {
		this.write({ type: "command", id, command });
	}

	/**
	 * Sends one command and resolves with the server's response for it. A failed command still resolves, with
	 * `success: false`; only a lost connection or a timeout rejects.
	 */
	request(command: Command, options: RequestOptions = {}): Promise<ResponseRecord> {
		if (this.closeReason !== undefined) {
			return Promise.reject(new Error("the connection is closed"));
		}
		const id = `r${++this.commandCount}`;
		const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
		return new Promise<ResponseRecord>((resolve, reject) => {
			const timer =
				timeoutMs > 0
					? setTimeout(() => {
							this.pendingRequests.delete(id);
							reject(new Error(`no response to ${command.type} after ${timeoutMs}ms`));
						}, timeoutMs)
					: undefined;
			this.pendingRequests.set(id, { resolve, reject, timer });
			this.write({ type: "command", id, command });
		});
	}

	/** Answers an extension UI request; an absent response revokes an earlier answer. */
	sendExtensionUIResponse(id: string, response: ExtensionUIResponse | undefined): void {
		this.write({ type: "extension_ui_response", id, response });
	}

	/** Answers one prompt of the running login. */
	sendAuthResponse(loginId: string, promptId: string, response: WireAuthPromptResponse): void {
		this.write({ type: "auth_response", loginId, promptId, response });
	}

	/** Cancels the running login; the server answers the login command when it stops. */
	sendAuthCancel(loginId: string): void {
		this.write({ type: "auth_cancel", loginId });
	}

	/** Every record the server sent, in order, after its sequence was validated. */
	onRecord(listener: (record: ServerRecord) => void): () => void {
		this.recordListeners.add(listener);
		return () => this.recordListeners.delete(listener);
	}

	/** The folded state after each record that changes it. */
	onState(listener: (state: RenderState) => void): () => void {
		this.stateListeners.add(listener);
		return () => this.stateListeners.delete(listener);
	}

	/** How the connection ended; fires once, also for a close that already happened. */
	onClose(listener: (close: AttachClose) => void): () => void {
		if (this.closeReason !== undefined) {
			listener(this.closeReason);
			return () => {};
		}
		this.closeListeners.add(listener);
		return () => this.closeListeners.delete(listener);
	}

	/** Asks the server to detach and lets the socket close. */
	close(): void {
		if (this.socket === undefined || this.socket.destroyed) {
			return;
		}
		this.write({ type: "bye", reason: "detach" });
		this.socket.end();
	}

	/** Splits the stream into lines and applies each record, in the order the server sent them. */
	private receive(chunk: string, resolve: (state: RenderState) => void, reject: (error: Error) => void): void {
		this.buffer += chunk;
		let newline = this.buffer.indexOf("\n");
		while (newline !== -1) {
			const line = this.buffer.slice(0, newline);
			this.buffer = this.buffer.slice(newline + 1);
			if (line.length > 0) {
				// Trust boundary: the line is our own server's JSON, so a malformed record is a protocol bug.
				this.handle(JSON.parse(line) as ServerRecord, resolve, reject);
			}
			newline = this.buffer.indexOf("\n");
		}
	}

	private handle(record: ServerRecord, resolve: (state: RenderState) => void, reject: (error: Error) => void): void {
		if (record.type === "response") {
			const pending = this.pendingRequests.get(record.id);
			if (pending !== undefined) {
				clearTimeout(pending.timer);
				this.pendingRequests.delete(record.id);
				pending.resolve(record);
			}
		}
		if (this.state === undefined && record.type === "bye") {
			const reason = record.message ? `${record.reason}: ${record.message}` : record.reason;
			const error = new Error(`the server refused the attach (${reason})`);
			this.closeReason = { bye: record };
			reject(error);
			this.socket?.end();
			return;
		}
		if (this.state === undefined) {
			if (record.type !== "welcome") {
				reject(new Error(`the server sent ${record.type} before its welcome`));
				this.socket?.end();
				return;
			}
			if (record.protocolVersion !== PROTOCOL_VERSION) {
				const error = new Error(
					`protocol version ${record.protocolVersion}, this client speaks ${PROTOCOL_VERSION}`,
				);
				this.closeReason = { error };
				reject(error);
				this.socket?.end();
				return;
			}
			this.state = { ...stateFromSnapshot(emptyState(record.session)), lastSeq: record.seq - 1 };
		}
		if (record.type === "state_snapshot" && !this.sawWelcome) {
			reject(new Error("the server sent a snapshot before its welcome"));
			this.socket?.end();
			return;
		}
		if (record.type === "welcome") {
			if (this.sawWelcome) {
				reject(new Error("the server sent a second welcome"));
				this.socket?.end();
				return;
			}
			this.sawWelcome = true;
		}
		const current = this.state;
		if (current === undefined) {
			return;
		}
		let state: RenderState;
		try {
			state = applyServerRecord(current, record);
		} catch (error) {
			this.closeReason = { error: error as Error };
			reject(error as Error);
			this.socket?.end();
			return;
		}
		this.state = state;
		for (const listener of this.recordListeners) {
			listener(record);
		}
		for (const listener of this.stateListeners) {
			listener(state);
		}
		if (record.type === "state_snapshot" && !this.settled) {
			this.settled = true;
			resolve(state);
		}
		if (record.type === "bye") {
			this.closeReason = { bye: record };
			this.socket?.end();
		}
	}

	private write(record: unknown): void {
		this.socket?.write(`${JSON.stringify(record)}\n`);
	}

	/** Settles every close listener once, with the first reason seen. */
	private finish(close: AttachClose): void {
		this.closeReason ??= close;
		const reason = close.error ?? new Error(`the server closed the connection (${close.bye?.reason ?? "unknown"})`);
		for (const pending of this.pendingRequests.values()) {
			clearTimeout(pending.timer);
			pending.reject(reason);
		}
		this.pendingRequests.clear();
		if (this.notified) {
			return;
		}
		this.notified = true;
		for (const listener of this.closeListeners) {
			listener(this.closeReason);
		}
	}
}

/** The state before the snapshot arrives, holding only what the welcome announced. */
function emptyState(session: { id: string; cwd: string; name?: string }): SessionState {
	return {
		session,
		thinkingLevel: "off",
		entries: [],
		queue: { steering: [], followUp: [] },
		isStreaming: false,
	};
}
