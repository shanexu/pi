/**
 * Parity between the in-process interactive mode and the attached client: the same scripted conversation
 * runs against the real session and faux provider in both backends, drawn into a virtual terminal, and
 * the comparable transcript is checked after every step. Only behavior is asserted, never layout
 * coordinates.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VirtualTerminal } from "../../../tui/test/virtual-terminal.ts";
import { runAttachedClient } from "../../../tui-client/src/main.ts";
import type { AgentSessionRuntime } from "../../src/core/agent-session-runtime.ts";
import { BlobStore } from "../../src/core/blob-store.ts";
import { InteractiveMode } from "../../src/modes/interactive/interactive-mode.ts";
import { SessionServer } from "../../src/modes/serve/session-server.ts";
import { startSocketServer } from "../../src/modes/serve/socket-transport.ts";
import { createHarness, type Harness } from "../suite/harness.ts";

type Backend = "legacy" | "attached";
type RenderMode = "regular" | "fullscreen";

interface ScriptStep {
	input: string;
	/** Text that marks the step complete in both backends. */
	waitFor: string;
}

const SCRIPT: readonly ScriptStep[] = [
	{ input: "hi there", waitFor: "all done" },
	{ input: "second question", waitFor: "second reply" },
];

/**
 * Lines the attached client intentionally does not draw. The startup banner belongs to the interactive
 * mode's own startup; the client receives the session state and renders no banner. Any other difference
 * is a parity bug and fails the comparison.
 */
const ALLOWED_DIFFERENCES: ReadonlyArray<{ reason: string; pattern: RegExp }> = [
	{
		reason: "startup banner logo and version",
		pattern: /^\s*[▀█]+\s+v\d+\.\d+\.\d+\s*$/,
	},
	{
		reason: "startup key hints",
		pattern: /^\s*[▀█]+\s+\S.*escape interrupt ·/,
	},
	{
		reason: "startup help hint",
		pattern: /^\s*Press option\+o to show full startup help/,
	},
	{
		reason: "startup docs notice",
		pattern: /^\s*Pi can explain its own features/,
	},
];

describe("attached client parity", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	describe.each<RenderMode>(["regular", "fullscreen"])("%s mode", (tuiMode) => {
		it("matches the in-process interactive mode step by step", async () => {
			vi.stubEnv("PI_OFFLINE", "1");
			const legacy = await runScript("legacy", tuiMode, SCRIPT);
			const attached = await runScript("attached", tuiMode, SCRIPT);

			expect(legacy).toHaveLength(SCRIPT.length);
			expect(attached).toHaveLength(SCRIPT.length);
			for (let step = 0; step < SCRIPT.length; step++) {
				expect(attached[step]).toEqual(legacy[step]);
			}

			// The comparison only means something if the frames hold the conversation itself.
			const finalScreen = legacy[SCRIPT.length - 1]!.join("\n");
			expect(finalScreen).toContain("hi there");
			expect(finalScreen).toContain("let me look");
			expect(finalScreen).toContain('echo text="hello"');
			expect(finalScreen).toContain("echo: hello");
			expect(finalScreen).toContain("all done");
			expect(finalScreen).toContain("second question");
			expect(finalScreen).toContain("second reply");
		}, 30_000);
	});

	it("answers /help and rejects an unknown command without asking the model", async () => {
		const harness = await createHarness({
			models: [{ id: "faux-reasoner", name: "faux-reasoner", reasoning: true }],
		});
		const cleanups: Array<() => Promise<void> | void> = [() => harness.cleanup()];
		try {
			const attached = await startAttachedClient(harness, "regular", cleanups);
			await waitFor(() => attached.transcript().includes("faux-reasoner"));
			attached.terminal.sendInput("/help");
			attached.terminal.sendInput("\r");
			await waitFor(() => attached.transcript().includes("not in the attached client yet"));
			attached.terminal.sendInput("/nope");
			attached.terminal.sendInput("\r");
			await waitFor(() => attached.transcript().includes("unknown command /nope"));
			expect(attached.transcript()).toContain("/model");
			expect(harness.getPendingResponseCount()).toBe(0);
		} finally {
			await runCleanups(cleanups);
		}
	});
});

/** Runs the script on one backend and returns the comparable screen after each step. */
async function runScript(backend: Backend, tuiMode: RenderMode, script: readonly ScriptStep[]): Promise<string[][]> {
	const harness = await createParityHarness();
	const cleanups: Array<() => Promise<void> | void> = [() => harness.cleanup()];
	try {
		const driver =
			backend === "legacy"
				? await startLegacyInteractiveMode(harness, tuiMode, cleanups)
				: await startAttachedClient(harness, tuiMode, cleanups);

		const frames: string[][] = [];
		for (const step of script) {
			driver.terminal.sendInput(step.input);
			driver.terminal.sendInput("\r");
			await waitFor(() => driver.transcript().includes(step.waitFor.toLowerCase()));
			await waitForIdle(harness);
			// The attached client coalesces footer reads and redraws asynchronously.
			await sleep(150);
			await driver.terminal.flush();
			frames.push(comparableLines(driver.screen()));
		}
		return frames;
	} finally {
		await runCleanups(cleanups);
	}
}

interface Driver {
	terminal: VirtualTerminal;
	transcript: () => string;
	/** The lines compared between backends: the full scroll buffer, or the visible alt screen. */
	screen: () => string[];
}

async function startLegacyInteractiveMode(
	harness: Harness,
	tuiMode: RenderMode,
	cleanups: Array<() => Promise<void> | void>,
): Promise<Driver> {
	const terminal = new VirtualTerminal(120, 40);
	const runtime = {
		session: harness.session,
		services: { agentDir: harness.tempDir },
		setBeforeSessionInvalidate: () => {},
		setRebindSession: () => {},
		newSession: async () => ({ cancelled: true }),
		fork: async () => ({ cancelled: true }),
		switchSession: async () => ({ cancelled: true }),
		importFromJsonl: async () => ({ cancelled: true }),
		takeUnreportedDiagnostics: () => [],
		dispose: async () => {},
	} as unknown as AgentSessionRuntime;
	const mode = new InteractiveMode(runtime, { terminal, tuiMode, initialThemeSetting: "dark" });
	await mode.init();
	const running = mode.run().catch(() => {});
	cleanups.push(() => {
		mode.stop();
		void running;
	});
	return {
		terminal,
		transcript: () => terminal.getScrollBuffer().join("\n").toLowerCase(),
		screen: () => (tuiMode === "fullscreen" ? terminal.getViewport() : terminal.getScrollBuffer()),
	};
}

async function startAttachedClient(
	harness: Harness,
	tuiMode: RenderMode,
	cleanups: Array<() => Promise<void> | void>,
): Promise<Driver> {
	const dir = mkdtempSync(join(tmpdir(), "pi-parity-"));
	cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
	const socketPath = join(dir, "session.sock");
	const server = new SessionServer({
		runtimeHost: {
			session: harness.session,
			setRebindSession: () => {},
			newSession: async () => ({ cancelled: true }),
			fork: async () => ({ cancelled: true }),
			switchSession: async () => ({ cancelled: true }),
		} as unknown as AgentSessionRuntime,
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
		tuiMode,
		logDirectory: "/tmp",
		terminal,
		signal: abort.signal,
		client: { name: "parity", version: "0" },
	});
	cleanups.push(async () => {
		abort.abort();
		await exiting.catch(() => {});
	});
	await waitFor(() => terminal.getScrollBuffer().join("\n").toLowerCase().includes("faux-reasoner"));
	return {
		terminal,
		transcript: () => terminal.getScrollBuffer().join("\n").toLowerCase(),
		screen: () => (tuiMode === "fullscreen" ? terminal.getViewport() : terminal.getScrollBuffer()),
	};
}

async function createParityHarness(): Promise<Harness> {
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
	harness.setResponses([
		fauxAssistantMessage([fauxThinking("let me look"), fauxToolCall("echo", { text: "hello" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("all done"),
		fauxAssistantMessage("second reply"),
	]);
	return harness;
}

/**
 * Trims padding, drops the documented visual differences, and collapses runs of blank lines to one.
 * Collapsing keeps the paragraph structure while ignoring how many blank rows fill the rest of a
 * fullscreen viewport: the legacy startup banner takes rows the attached client does not draw, so the
 * two documents end at different heights above the same fixed dock.
 */
function comparableLines(buffer: string[]): string[] {
	const lines: string[] = [];
	for (const raw of buffer) {
		const line = raw.trimEnd();
		if (ALLOWED_DIFFERENCES.some((difference) => difference.pattern.test(line))) continue;
		if (line === "" && (lines.length === 0 || lines[lines.length - 1] === "")) continue;
		lines.push(line);
	}
	while (lines.length > 0 && lines[lines.length - 1] === "") {
		lines.pop();
	}
	return lines;
}

async function runCleanups(cleanups: Array<() => Promise<void> | void>): Promise<void> {
	for (const cleanup of cleanups.splice(0).reverse()) {
		await cleanup();
	}
}

/** The scripts wait for the session to stop streaming before taking a frame. */
async function waitForIdle(harness: Harness): Promise<void> {
	const deadline = Date.now() + 10_000;
	while (harness.session.isStreaming) {
		if (Date.now() > deadline) {
			throw new Error("the session did not become idle");
		}
		await sleep(10);
	}
}

/** Polls until the condition holds; rendering and socket traffic are asynchronous. */
async function waitFor(condition: () => boolean, timeoutMs = 10_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) {
			throw new Error("the parity driver did not reach the expected state");
		}
		await sleep(10);
	}
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
