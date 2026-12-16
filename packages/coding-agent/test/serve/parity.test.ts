/**
 * Parity at the transcript level: a real session behind the server, driven by the faux provider, drawn by
 * the attached client. Only behavior is asserted, never layout coordinates.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { VirtualTerminal } from "../../../tui/test/virtual-terminal.ts";
import { runAttachedClient } from "../../../tui-client/src/main.ts";
import type { AgentSessionRuntime } from "../../src/core/agent-session-runtime.ts";
import { BlobStore } from "../../src/core/blob-store.ts";
import { SessionServer } from "../../src/modes/serve/session-server.ts";
import { startSocketServer } from "../../src/modes/serve/socket-transport.ts";
import { createHarness, type Harness } from "../suite/harness.ts";

/** Stands in for the runtime the serve mode would host; the session is the real one. */
function runtimeOf(harness: Harness): AgentSessionRuntime {
	return {
		session: harness.session,
		setRebindSession: () => {},
		newSession: async () => ({ cancelled: true }),
		fork: async () => ({ cancelled: true }),
		switchSession: async () => ({ cancelled: true }),
	} as unknown as AgentSessionRuntime;
}

describe("attached client parity", () => {
	const cleanups: Array<() => Promise<void> | void> = [];

	afterEach(async () => {
		for (const cleanup of cleanups.splice(0).reverse()) {
			await cleanup();
		}
	});

	it("shows the prompt, a thinking block, the tool row and the assistant reply", async () => {
		const harness = await createHarness({
			tools: [
				{
					name: "echo",
					label: "echo",
					description: "echoes",
					parameters: { type: "object", properties: { text: { type: "string" } } } as never,
					execute: async (_id, params) => ({
						content: [{ type: "text", text: `echo: ${(params as { text: string }).text}` }],
						details: undefined,
					}),
				},
			],
			initialActiveToolNames: ["echo"],
			models: [{ id: "faux-reasoner", name: "faux-reasoner", reasoning: true }],
			settings: { defaultThinkingLevel: "high" },
		});
		cleanups.push(() => harness.cleanup());
		harness.setResponses([
			fauxAssistantMessage([fauxThinking("let me look"), fauxToolCall("echo", { text: "hello" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("all done"),
		]);

		const dir = mkdtempSync(join(tmpdir(), "pi-parity-"));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const socketPath = join(dir, "session.sock");
		const server = new SessionServer({
			runtimeHost: runtimeOf(harness),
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

		const terminal = new VirtualTerminal(120, 40);
		const abort = new AbortController();
		const exiting = runAttachedClient({
			socketPath,
			cwd: "/tmp",
			tuiMode: "regular",
			logDirectory: "/tmp",
			terminal,
			signal: abort.signal,
			client: { name: "parity", version: "0" },
		});

		await waitFor(() => transcript(terminal).includes("faux-reasoner"));
		terminal.sendInput("hi there");
		terminal.sendInput("\r");
		await waitFor(() => transcript(terminal).includes("all done"));

		await terminal.flush();
		const screen = transcript(terminal);
		expect(screen).toContain("hi there");
		expect(screen).toContain("faux-reasoner");
		expect(screen).toContain("thinking");
		expect(screen).toContain("echo");
		expect(screen).toContain("all done");
		expect(harness.getPendingResponseCount()).toBe(0);

		abort.abort();
		await expect(exiting).resolves.toBe(0);
	});

	it("answers /help and rejects an unknown command without asking the model", async () => {
		const harness = await createHarness({});
		cleanups.push(() => harness.cleanup());

		const dir = mkdtempSync(join(tmpdir(), "pi-parity-"));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const socketPath = join(dir, "session.sock");
		const server = new SessionServer({
			runtimeHost: runtimeOf(harness),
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

		const terminal = new VirtualTerminal(120, 40);
		const abort = new AbortController();
		const exiting = runAttachedClient({
			socketPath,
			cwd: "/tmp",
			tuiMode: "regular",
			logDirectory: "/tmp",
			terminal,
			signal: abort.signal,
			client: { name: "parity", version: "0" },
		});

		await waitFor(() => transcript(terminal).includes("faux-1"));
		terminal.sendInput("/help");
		terminal.sendInput("\r");
		await waitFor(() => transcript(terminal).includes("not in the attached client yet"));
		terminal.sendInput("/nope");
		terminal.sendInput("\r");
		await waitFor(() => transcript(terminal).includes("unknown command /nope"));
		expect(transcript(terminal)).toContain("/model");
		expect(harness.getPendingResponseCount()).toBe(0);

		abort.abort();
		await expect(exiting).resolves.toBe(0);
	});
});

/** Everything written to the screen, including lines scrolled out of the viewport. */
function transcript(terminal: VirtualTerminal): string {
	return terminal.getScrollBuffer().join("\n").toLowerCase();
}

/** Polls until the condition holds; rendering and socket traffic are asynchronous. */
async function waitFor(condition: () => boolean, timeoutMs = 10_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) {
			throw new Error("the attached client did not reach the expected state");
		}
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}
