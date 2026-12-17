/**
 * A real socket between SessionServer and AttachClient: hello, snapshot, a prompt that produces events, detach.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { afterEach, describe, expect, it } from "vitest";
import { VirtualTerminal } from "../../../tui/test/virtual-terminal.ts";
import { AttachClient } from "../../../tui-client/src/client.ts";
import { runAttachedClient } from "../../../tui-client/src/main.ts";
import type { AgentSessionEvent } from "../../src/core/agent-session.ts";
import type { AgentSessionRuntime } from "../../src/core/agent-session-runtime.ts";
import { BlobStore } from "../../src/core/blob-store.ts";
import type { ExtensionError, ExtensionUIContext } from "../../src/core/extensions/index.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { SessionServer } from "../../src/modes/serve/session-server.ts";
import { type SocketServer, startSocketServer } from "../../src/modes/serve/socket-transport.ts";

const assistant: AgentMessage = {
	role: "assistant",
	content: [{ type: "text", text: "the answer" }],
	api: "openai-completions",
	provider: "test",
	model: "test-model",
	usage: {
		input: 1,
		output: 1,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 2,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	},
	stopReason: "stop",
	timestamp: 1_700_000_001_000,
};

/** A session that records prompts and hands the test its event channel. */
function fakeRuntime(fullscreenExitOutput: "transcript" | "resume-hint" = "transcript"): {
	runtime: AgentSessionRuntime;
	emit: (event: AgentSessionEvent) => void;
	prompts: string[];
	ui: () => ExtensionUIContext | undefined;
	onError: () => ((error: ExtensionError) => void) | undefined;
} {
	const subscribers = new Set<(event: AgentSessionEvent) => void>();
	const prompts: string[] = [];
	let ui: ExtensionUIContext | undefined;
	let onError: ((error: ExtensionError) => void) | undefined;
	const session = {
		sessionId: "session-1",
		sessionFile: "/tmp/session-1.jsonl",
		model: { provider: "test", id: "test-model" },
		thinkingLevel: "off",
		steeringMode: "all",
		followUpMode: "all",
		settingsManager: SettingsManager.inMemory({ fullscreenExitOutput }),
		isStreaming: false,
		state: { model: { provider: "test", id: "test-model", reasoning: false } },
		autoCompactionEnabled: false,
		routedModel: undefined,
		modelRuntime: { isUsingSubscription: () => false, getAvailableSnapshot: () => [{ provider: "test" }] },
		getContextUsage: () => undefined,
		getSteeringMessages: () => [],
		getFollowUpMessages: () => [],
		getLastAssistantText: () => "the answer",
		subscribe: (handler: (event: AgentSessionEvent) => void) => {
			subscribers.add(handler);
			return () => subscribers.delete(handler);
		},
		bindExtensions: async (options: {
			uiContext?: ExtensionUIContext;
			onError?: (error: ExtensionError) => void;
		}) => {
			ui = options.uiContext;
			onError = options.onError;
		},
		sessionManager: { getEntries: () => [], getCwd: () => "/tmp", getSessionName: () => undefined },
		prompt: async (text: string) => {
			prompts.push(text);
			for (const subscriber of subscribers) {
				subscriber({ type: "message_start", message: assistant });
				subscriber({ type: "message_end", message: assistant });
			}
		},
	};
	return {
		runtime: {
			session,
			setRebindSession: () => {},
			newSession: async () => ({ cancelled: false }),
			fork: async () => ({ cancelled: false }),
			switchSession: async () => ({ cancelled: false }),
		} as unknown as AgentSessionRuntime,
		emit: (event) => {
			for (const subscriber of subscribers) subscriber(event);
		},
		prompts,
		ui: () => ui,
		onError: () => onError,
	};
}

describe("attach client over a socket", () => {
	const cleanups: Array<() => Promise<void> | void> = [];

	afterEach(async () => {
		for (const cleanup of cleanups.splice(0).reverse()) {
			await cleanup();
		}
	});

	it("shakes hands, sends a prompt, and renders the reply the server streams back", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-attach-"));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const socketPath = join(dir, "session.sock");
		const { runtime, prompts } = fakeRuntime();
		const server = new SessionServer({
			runtimeHost: runtime,
			server: { name: "pi", version: "test" },
			blobs: new BlobStore(join(dir, "blobs")),
		});
		const socketServer: SocketServer = await startSocketServer({
			socketPath,
			onConnection: (connection) => {
				server.attach(connection);
				return (line) => server.receive(line);
			},
		});
		cleanups.push(() => socketServer.close());
		cleanups.push(() => server.dispose());

		const client = new AttachClient({ socketPath, client: { name: "attach-test", version: "0" } });
		cleanups.push(() => client.close());
		const state = await client.connect();
		expect(state.session.session.id).toBe("session-1");

		client.send({ type: "prompt", message: "say the answer" }, "p1");
		await waitFor(() => prompts.length === 1);
		expect(prompts).toEqual(["say the answer"]);
		await waitFor(() => client.current?.messages.some((message) => message.role === "assistant") === true);
		const reply = client.current?.messages.at(-1);
		expect(reply?.role).toBe("assistant");
	});

	it("draws the session it attached to and exits 0 when detached", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-attach-"));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const socketPath = join(dir, "session.sock");
		const { runtime } = fakeRuntime();
		const server = new SessionServer({
			runtimeHost: runtime,
			server: { name: "pi", version: "test" },
			blobs: new BlobStore(join(dir, "blobs")),
		});
		const socketServer = await startSocketServer({
			socketPath,
			onConnection: (connection) => {
				server.attach(connection);
				return (line) => server.receive(line);
			},
		});
		cleanups.push(() => socketServer.close());
		cleanups.push(() => server.dispose());

		const terminal = new VirtualTerminal(100, 40);
		const abort = new AbortController();
		const exiting = runAttachedClient({
			socketPath,
			cwd: "/tmp",
			tuiMode: "regular",
			logDirectory: "/tmp",
			terminal,
			signal: abort.signal,
			client: { name: "attach-test", version: "0" },
		});
		await waitFor(() => terminal.getViewport().join("\n").includes("test-model"));
		abort.abort();
		await expect(exiting).resolves.toBe(0);
	});

	it("draws the session in the fullscreen renderer and exits 0 when detached", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-attach-"));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const socketPath = join(dir, "session.sock");
		const { runtime } = fakeRuntime();
		const server = new SessionServer({
			runtimeHost: runtime,
			server: { name: "pi", version: "test" },
			blobs: new BlobStore(join(dir, "blobs")),
		});
		const socketServer: SocketServer = await startSocketServer({
			socketPath,
			onConnection: (connection) => {
				server.attach(connection);
				return (line) => server.receive(line);
			},
		});
		cleanups.push(() => socketServer.close());
		cleanups.push(() => server.dispose());

		const terminal = new VirtualTerminal(100, 40);
		const abort = new AbortController();
		const exiting = runAttachedClient({
			socketPath,
			cwd: "/tmp",
			tuiMode: "fullscreen",
			logDirectory: dir,
			terminal,
			signal: abort.signal,
			client: { name: "attach-test", version: "0" },
		});
		await waitFor(() => terminal.getViewport().join("\n").includes("test-model"));
		abort.abort();
		await expect(exiting).resolves.toBe(0);
		expect(terminal.getViewport().join("\n")).toContain("test-model");
	});

	it("leaves the alt screen without dumping the transcript when fullscreenExitOutput is resume-hint", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-attach-"));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const socketPath = join(dir, "session.sock");
		const { runtime } = fakeRuntime("resume-hint");
		const server = new SessionServer({
			runtimeHost: runtime,
			server: { name: "pi", version: "test" },
			blobs: new BlobStore(join(dir, "blobs")),
		});
		const socketServer: SocketServer = await startSocketServer({
			socketPath,
			onConnection: (connection) => {
				server.attach(connection);
				return (line) => server.receive(line);
			},
		});
		cleanups.push(() => socketServer.close());
		cleanups.push(() => server.dispose());

		const terminal = new VirtualTerminal(100, 40);
		const abort = new AbortController();
		const exiting = runAttachedClient({
			socketPath,
			cwd: "/tmp",
			tuiMode: "fullscreen",
			logDirectory: dir,
			terminal,
			signal: abort.signal,
			client: { name: "attach-test", version: "0" },
		});
		await waitFor(() => terminal.getViewport().join("\n").includes("test-model"));
		abort.abort();
		await expect(exiting).resolves.toBe(0);
		expect(terminal.getViewport().join("\n")).not.toContain("test-model");
	});

	it("draws an extension error with its stack in the transcript", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-attach-"));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const socketPath = join(dir, "session.sock");
		const { runtime, onError } = fakeRuntime();
		const server = new SessionServer({
			runtimeHost: runtime,
			server: { name: "pi", version: "test" },
			blobs: new BlobStore(join(dir, "blobs")),
		});
		const socketServer = await startSocketServer({
			socketPath,
			onConnection: (connection) => {
				server.attach(connection);
				return (line) => server.receive(line);
			},
		});
		cleanups.push(() => socketServer.close());
		cleanups.push(() => server.dispose());

		const terminal = new VirtualTerminal(100, 40);
		const abort = new AbortController();
		const exiting = runAttachedClient({
			socketPath,
			cwd: "/tmp",
			tuiMode: "regular",
			logDirectory: "/tmp",
			terminal,
			signal: abort.signal,
			client: { name: "attach-test", version: "0" },
		});
		await waitFor(() => terminal.getViewport().join("\n").includes("test-model"));
		onError()?.({
			extensionPath: "/tmp/ext.ts",
			event: "message_end",
			error: "boom",
			stack: "Error: boom\n    at handler (/tmp/ext.ts:1:2)",
		});
		await waitFor(() => terminal.getViewport().join("\n").includes('Extension "/tmp/ext.ts" error: boom'));
		expect(terminal.getViewport().join("\n")).toContain("at handler (/tmp/ext.ts:1:2)");
		abort.abort();
		await expect(exiting).resolves.toBe(0);
	});

	it("resets the transcript and extension UI after /new switches the session", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-attach-"));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const socketPath = join(dir, "session.sock");
		const { runtime, ui } = switchableRuntime();
		const server = new SessionServer({
			runtimeHost: runtime,
			server: { name: "pi", version: "test" },
			blobs: new BlobStore(join(dir, "blobs")),
		});
		const socketServer = await startSocketServer({
			socketPath,
			onConnection: (connection) => {
				server.attach(connection);
				return (line) => server.receive(line);
			},
		});
		cleanups.push(() => socketServer.close());
		cleanups.push(() => server.dispose());

		const terminal = new VirtualTerminal(100, 40);
		const abort = new AbortController();
		const exiting = runAttachedClient({
			socketPath,
			cwd: "/tmp",
			tuiMode: "regular",
			logDirectory: dir,
			terminal,
			signal: abort.signal,
			client: { name: "attach-test", version: "0" },
		});
		await waitFor(() => terminal.getViewport().join("\n").includes("before switch"));
		await waitFor(() => ui() !== undefined);
		ui()?.setStatus("stale-key", "stale status");
		await waitFor(() => terminal.getViewport().join("\n").includes("stale status"));
		terminal.sendInput("/new");
		terminal.sendInput("\r");
		await waitFor(() => terminal.getViewport().join("\n").includes("New session started."));
		const viewport = terminal.getViewport().join("\n");
		expect(viewport).not.toContain("before switch");
		expect(viewport).not.toContain("stale status");
		abort.abort();
		await expect(exiting).resolves.toBe(0);
	});

	it("answers an extension dialog on the attached terminal", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-attach-"));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const socketPath = join(dir, "session.sock");
		const { runtime, ui } = fakeRuntime();
		const server = new SessionServer({
			runtimeHost: runtime,
			server: { name: "pi", version: "test" },
			blobs: new BlobStore(join(dir, "blobs")),
		});
		const socketServer = await startSocketServer({
			socketPath,
			onConnection: (connection) => {
				server.attach(connection);
				return (line) => server.receive(line);
			},
		});
		cleanups.push(() => socketServer.close());
		cleanups.push(() => server.dispose());

		const terminal = new VirtualTerminal(100, 40);
		const abort = new AbortController();
		const exiting = runAttachedClient({
			socketPath,
			cwd: "/tmp",
			tuiMode: "regular",
			logDirectory: "/tmp",
			terminal,
			signal: abort.signal,
			client: { name: "attach-test", version: "0" },
		});
		await waitFor(() => ui() !== undefined);
		const answer = ui()?.select("Pick one", ["alpha", "beta"]);
		await waitFor(() => terminal.getViewport().join("\n").includes("beta"));
		terminal.sendInput("\r");
		await expect(answer).resolves.toBe("alpha");
		abort.abort();
		await expect(exiting).resolves.toBe(0);
	});
});

/** A runtime that swaps to an empty second session on newSession and fires the server's rebind hook. */
function switchableRuntime(): {
	runtime: AgentSessionRuntime;
	ui: () => ExtensionUIContext | undefined;
} {
	const entries = [
		{
			id: "e1",
			parentId: null,
			timestamp: "2026-12-16T00:00:00.000Z",
			type: "message",
			message: { role: "user", content: "before switch", timestamp: 1 } as AgentMessage,
		},
	];
	let currentUi: ExtensionUIContext | undefined;
	const makeSession = (sessionId: string, sessionEntries: unknown[]) => ({
		sessionId,
		sessionFile: `/tmp/${sessionId}.jsonl`,
		sessionName: undefined,
		model: { provider: "test", id: "test-model" },
		thinkingLevel: "off",
		isStreaming: false,
		state: { model: { provider: "test", id: "test-model", reasoning: false } },
		autoCompactionEnabled: false,
		routedModel: undefined,
		modelRuntime: { isUsingSubscription: () => false, getAvailableSnapshot: () => [{ provider: "test" }] },
		getContextUsage: () => undefined,
		getSteeringMessages: () => [],
		getFollowUpMessages: () => [],
		getLastAssistantText: () => "the answer",
		subscribe: () => () => {},
		bindExtensions: async (options: { uiContext?: ExtensionUIContext }) => {
			currentUi = options.uiContext;
		},
		sessionManager: {
			getEntries: () => sessionEntries,
			getCwd: () => "/tmp",
			getSessionName: () => undefined,
		},
	});
	let session = makeSession("session-1", entries);
	let rebind: ((session: unknown) => Promise<void>) | undefined;
	return {
		runtime: {
			get session() {
				return session;
			},
			setRebindSession: (callback: (session: unknown) => Promise<void>) => {
				rebind = callback;
			},
			newSession: async () => {
				session = makeSession("session-2", []);
				await rebind?.(session);
				return { cancelled: false };
			},
			fork: async () => ({ cancelled: false }),
			switchSession: async () => ({ cancelled: false }),
			takeUnreportedDiagnostics: () => [],
		} as unknown as AgentSessionRuntime,
		ui: () => currentUi,
	};
}

/** Polls until the condition holds; the socket path is asynchronous on both ends. */
async function waitFor(condition: () => boolean, timeoutMs = 5000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) {
			throw new Error("the attachment did not reach the expected state");
		}
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}
