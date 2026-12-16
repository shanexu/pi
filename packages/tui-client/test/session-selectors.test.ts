/**
 * The session and fork overlays read and mutate sessions through protocol commands and close with a status line.
 */

import type { Command } from "@earendil-works/pi-protocol";
import { setKeybindings, TuiMainScreen } from "@earendil-works/pi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import type { CommandHost } from "../src/commands/host.ts";
import { KeybindingsManager } from "../src/keybindings-manager.ts";
import { openForkSelector, openSessionSelector } from "../src/session-selectors.ts";
import { initTheme } from "../src/theme/theme.ts";

const BASE_STATE = {
	thinkingLevel: "high",
	isStreaming: false,
	isCompacting: false,
	steeringMode: "one-at-a-time",
	followUpMode: "one-at-a-time",
	sessionId: "s1",
	sessionFile: "/tmp/active.jsonl",
	autoCompactionEnabled: true,
	messageCount: 0,
	pendingMessageCount: 0,
} as const;

const WIRE_SESSIONS = [
	{
		path: "/tmp/a.jsonl",
		id: "a",
		cwd: "/tmp",
		name: "Alpha",
		created: "2026-01-01T00:00:00.000Z",
		modified: "2026-01-02T00:00:00.000Z",
		messageCount: 2,
		firstMessage: "hello",
		allMessagesText: "hello world",
	},
	{
		path: "/tmp/b.jsonl",
		id: "b",
		cwd: "/tmp",
		name: "Beta",
		created: "2026-01-01T00:00:00.000Z",
		modified: "2026-01-03T00:00:00.000Z",
		messageCount: 1,
		firstMessage: "bye",
		allMessagesText: "bye",
	},
];

function fakeCall(answers: Record<string, unknown>, calls: Command[]): CommandHost["call"] {
	return (async (command: Command) => {
		calls.push(command);
		const answer = answers[command.type];
		if (typeof answer === "function") {
			return answer(command);
		}
		if (!(command.type in answers)) {
			throw new Error(`unexpected command ${command.type}`);
		}
		return answer;
	}) as CommandHost["call"];
}

function testTui(): { tui: TuiMainScreen; terminal: VirtualTerminal } {
	const terminal = new VirtualTerminal(100, 30);
	const tui = new TuiMainScreen(terminal, false);
	tui.start();
	return { tui, terminal };
}

async function waitFor(tui: TuiMainScreen, condition: () => boolean, timeoutMs = 2000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) {
			throw new Error("the selector did not render");
		}
		tui.renderNow();
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

describe("session selectors", () => {
	beforeEach(() => {
		setKeybindings(new KeybindingsManager());
		initTheme(undefined, false);
	});

	it("lists sessions and switches through switch_session", async () => {
		const { tui, terminal } = testTui();
		const calls: Command[] = [];
		const call = fakeCall(
			{
				get_state: BASE_STATE,
				get_sessions: { sessions: WIRE_SESSIONS },
				switch_session: { cancelled: false },
			},
			calls,
		);
		const answer = openSessionSelector(tui, { call });
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("Beta"));
		terminal.sendInput("\r");
		await expect(answer).resolves.toBe("Resumed session");
		expect(calls.filter((command) => command.type === "switch_session")).toEqual([
			{ type: "switch_session", sessionPath: "/tmp/b.jsonl" },
		]);
		tui.stop();
	});

	it("deletes a session through delete_session after confirmation", async () => {
		const { tui, terminal } = testTui();
		const calls: Command[] = [];
		const call = fakeCall(
			{
				get_state: BASE_STATE,
				get_sessions: { sessions: WIRE_SESSIONS },
				delete_session: { ok: true, method: "trash" },
			},
			calls,
		);
		const answer = openSessionSelector(tui, { call });
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("Beta"));
		terminal.sendInput("\x04");
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("Delete session?"));
		terminal.sendInput("\r");
		await waitFor(tui, () => calls.some((command) => command.type === "delete_session"));
		expect(calls.find((command) => command.type === "delete_session")).toEqual({
			type: "delete_session",
			sessionPath: "/tmp/b.jsonl",
		});
		terminal.sendInput("\x1b");
		await expect(answer).resolves.toBeUndefined();
		tui.stop();
	});

	it("lists fork messages, forks the selected one and copies its text to the editor", async () => {
		const { tui, terminal } = testTui();
		const calls: Command[] = [];
		let editorText: string | undefined;
		const call = fakeCall(
			{
				get_fork_messages: {
					messages: [
						{ entryId: "e1", text: "first" },
						{ entryId: "e2", text: "second" },
					],
				},
				fork: { text: "second", cancelled: false },
			},
			calls,
		);
		const answer = openForkSelector(tui, {
			call,
			setEditorText: (text) => {
				editorText = text;
			},
		});
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("second"));
		terminal.sendInput("\r");
		await expect(answer).resolves.toBe("Forked to new session");
		expect(calls.find((command) => command.type === "fork")).toEqual({ type: "fork", entryId: "e2" });
		expect(editorText).toBe("second");
		tui.stop();
	});

	it("reports when there are no messages to fork from", async () => {
		const { tui } = testTui();
		const calls: Command[] = [];
		const call = fakeCall({ get_fork_messages: { messages: [] } }, calls);
		await expect(openForkSelector(tui, { call, setEditorText: () => {} })).resolves.toBe("No messages to fork from");
		tui.stop();
	});
});
