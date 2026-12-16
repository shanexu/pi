/**
 * The tree navigation flow: summaries, queue restore, aborted summaries reopen the tree, and the chosen
 * entry's editor text reaches the editor.
 */
import type {
	Command,
	WireSessionEntry as SessionEntry,
	WireSessionTreeNode as SessionTreeNode,
} from "@earendil-works/pi-protocol";
import { setKeybindings, TuiMainScreen } from "@earendil-works/pi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import type { CommandHost } from "../src/commands/host.ts";
import { KeybindingsManager } from "../src/keybindings-manager.ts";
import { initTheme } from "../src/theme/theme.ts";
import { openTreeSelector, type TreeSelectorContext } from "../src/tree-selectors.ts";

const USER: SessionEntry = {
	type: "message",
	id: "u1",
	parentId: null,
	timestamp: "2026-01-01T00:00:00.000Z",
	message: { role: "user", content: "hello", timestamp: 1 },
};

const ASSISTANT: SessionEntry = {
	type: "message",
	id: "a1",
	parentId: "u1",
	timestamp: "2026-01-01T00:00:01.000Z",
	message: {
		role: "assistant",
		content: [{ type: "text", text: "world" }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-sonnet-4",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: 2,
	},
};

const TREE: SessionTreeNode[] = [{ entry: USER, children: [{ entry: ASSISTANT, children: [] }] }];

function testTui(): { tui: TuiMainScreen; terminal: VirtualTerminal } {
	const terminal = new VirtualTerminal(100, 30);
	const tui = new TuiMainScreen(terminal, false);
	tui.start();
	return { tui, terminal };
}

async function waitFor(tui: TuiMainScreen, condition: () => boolean, timeoutMs = 2000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) throw new Error("the tree selector did not render");
		tui.renderNow();
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

interface FlowOptions {
	answers?: Record<string, unknown>;
	skipPrompt?: boolean;
	editorText?: string;
	streaming?: boolean;
	queued?: { steering: string[]; followUp: string[] };
	navigateResult?: unknown;
	tree?: SessionTreeNode[];
	leafId?: string;
}

function makeContext(calls: Command[], options: FlowOptions = {}) {
	const notes: string[] = [];
	let editorText = options.editorText ?? "";
	let escapeHandler: (() => void) | undefined = () => {};
	const indicators: boolean[] = [];
	let stateCalls = 0;
	const call = (async (command: Command) => {
		calls.push(command);
		if (options.answers !== undefined && command.type in options.answers) {
			return options.answers[command.type];
		}
		switch (command.type) {
			case "get_settings":
				return { treeFilterMode: "default", branchSummarySkipPrompt: options.skipPrompt ?? true };
			case "get_tree":
				return { tree: options.tree ?? TREE, leafId: options.leafId ?? "a1" };
			case "get_state":
				stateCalls++;
				return {
					thinkingLevel: "high",
					isStreaming: options.streaming === true && stateCalls === 1,
					isCompacting: false,
					steeringMode: "one-at-a-time",
					followUpMode: "one-at-a-time",
					sessionId: "s1",
					sessionFile: "/tmp/active.jsonl",
					autoCompactionEnabled: true,
					messageCount: 2,
					pendingMessageCount: 0,
				};
			case "clear_queue":
				return options.queued ?? { steering: [], followUp: [] };
			case "abort":
			case "abort_branch_summary":
				return undefined;
			case "navigate_tree":
				return options.navigateResult ?? { editorText: "hello", cancelled: false };
			default:
				throw new Error(`unexpected command ${command.type}`);
		}
	}) as CommandHost["call"];
	const context: TreeSelectorContext = {
		call,
		note: (text) => notes.push(text),
		copyText: async () => true,
		getEditorText: () => editorText,
		setEditorText: (text) => {
			editorText = text;
		},
		setBranchSummaryIndicator: (active) => indicators.push(active),
		setEscapeHandler: (handler) => {
			const previous = escapeHandler;
			escapeHandler = handler;
			return previous;
		},
	};
	return { context, notes, indicators, getEditorText: () => editorText, getEscapeHandler: () => escapeHandler };
}

describe("tree navigation flow", () => {
	beforeEach(() => {
		setKeybindings(new KeybindingsManager());
		initTheme(undefined, false);
	});

	it("reports an empty tree without opening the overlay", async () => {
		const { tui } = testTui();
		const calls: Command[] = [];
		const { context } = makeContext(calls, { tree: [] });
		await expect(openTreeSelector(tui, context)).resolves.toBe("No entries in session");
		tui.stop();
	});

	it("navigates to the parent user message and fills an empty editor", async () => {
		const { tui, terminal } = testTui();
		const calls: Command[] = [];
		const { context, getEditorText } = makeContext(calls);
		const answer = openTreeSelector(tui, context);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("hello"));
		terminal.sendInput("\x1b[A");
		terminal.sendInput("\r");
		await expect(answer).resolves.toBe("Navigated to selected point");
		expect(calls.find((command) => command.type === "navigate_tree")).toEqual({
			type: "navigate_tree",
			entryId: "u1",
		});
		expect(getEditorText()).toBe("hello");
		tui.stop();
	});

	it("summarizes when asked and restores the escape handler afterwards", async () => {
		const { tui, terminal } = testTui();
		const calls: Command[] = [];
		const { context, indicators, getEscapeHandler } = makeContext(calls, {
			skipPrompt: false,
			navigateResult: { cancelled: false },
		});
		const answer = openTreeSelector(tui, context);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("hello"));
		terminal.sendInput("\x1b[A");
		terminal.sendInput("\r");
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("Summarize branch?"));
		terminal.sendInput("\x1b[B");
		terminal.sendInput("\r");
		await expect(answer).resolves.toBe("Navigated to selected point");
		expect(calls.find((command) => command.type === "navigate_tree")).toEqual({
			type: "navigate_tree",
			entryId: "u1",
			summarize: true,
		});
		expect(indicators).toEqual([true, false]);
		expect(getEscapeHandler()).toBeDefined();
		tui.stop();
	});

	it("restores queued messages and aborts a running turn", async () => {
		const { tui, terminal } = testTui();
		const calls: Command[] = [];
		const { context, getEditorText } = makeContext(calls, {
			streaming: true,
			queued: { steering: ["queued"], followUp: [] },
			editorText: "typed",
		});
		const answer = openTreeSelector(tui, context);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("hello"));
		terminal.sendInput("\x1b[A");
		terminal.sendInput("\r");
		await expect(answer).resolves.toBe("Navigated to selected point");
		expect(getEditorText()).toBe("queued\n\ntyped");
		expect(calls.some((command) => command.type === "abort")).toBe(true);
		tui.stop();
	});

	it("reopens the tree after an aborted branch summary and reports cancellation on cancel", async () => {
		const { tui, terminal } = testTui();
		const calls: Command[] = [];
		const { context, notes } = makeContext(calls, {
			skipPrompt: true,
			navigateResult: { aborted: true, cancelled: false },
		});
		const answer = openTreeSelector(tui, context);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("hello"));
		terminal.sendInput("\x1b[A");
		terminal.sendInput("\r");
		await waitFor(tui, () => calls.filter((command) => command.type === "get_tree").length === 2);
		expect(notes).toContain("Branch summarization cancelled");
		terminal.sendInput("\x1b");
		await expect(answer).resolves.toBeUndefined();
		tui.stop();
	});
});
