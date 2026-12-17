/**
 * `ClientEditor`: submit, follow-up, queue restore and detach keys, and the app bindings it hands to the client.
 */
import { describe, expect, it } from "vitest";
import { ClientEditor, type ClientEditorHandlers } from "../src/editor.ts";
import { KeybindingsManager } from "../src/keybindings-manager.ts";

interface Recorder {
	prompts: string[];
	followUps: string[];
	restores: Array<{ abort?: boolean }>;
	detaches: number;
	pastes: number;
	streaming: boolean;
	actions: string[];
	doubleEscapeAction: "tree" | "fork" | "none";
	doubleEscapes: Array<"tree" | "fork">;
	histories: string[][];
	pastedTexts: string[];
}

/** An editor with no terminal behind it; the handlers record what the keys did. */
function editorWith(recorder: Recorder): ClientEditor {
	const tui = { requestRender: () => {} } as never;
	const keybindings = new KeybindingsManager();
	const handlers: ClientEditorHandlers = {
		onPrompt: (text) => recorder.prompts.push(text),
		onFollowUp: (text) => recorder.followUps.push(text),
		onPasteImage: () => {
			recorder.pastes += 1;
		},
		onDetach: () => {
			recorder.detaches += 1;
		},
		onRestoreQueues: (options) => recorder.restores.push(options),
		getDoubleEscapeAction: () => recorder.doubleEscapeAction,
		onDoubleEscape: (action) => recorder.doubleEscapes.push(action),
		onHistoryChange: (history) => recorder.histories.push([...history]),
		onPasteText: (text) => {
			recorder.pastedTexts.push(text);
			return text === "handled";
		},
		isStreaming: () => recorder.streaming,
		actions: {
			"app.tools.expand": () => recorder.actions.push("tools.expand"),
			"app.thinking.toggle": () => recorder.actions.push("thinking.toggle"),
			"app.thinking.cycle": () => recorder.actions.push("thinking.cycle"),
			"app.model.cycleForward": () => recorder.actions.push("model.forward"),
			"app.model.cycleBackward": () => recorder.actions.push("model.backward"),
			"app.model.select": () => recorder.actions.push("model.select"),
			"app.message.dequeue": () => recorder.actions.push("dequeue"),
			"app.message.copy": () => recorder.actions.push("copy"),
			"app.session.new": () => recorder.actions.push("session.new"),
		},
	};
	return new ClientEditor(tui, keybindings, handlers);
}

const recorder = (): Recorder => ({
	prompts: [],
	followUps: [],
	restores: [],
	detaches: 0,
	pastes: 0,
	streaming: false,
	actions: [],
	doubleEscapeAction: "tree",
	doubleEscapes: [],
	histories: [],
	pastedTexts: [],
});

describe("ClientEditor", () => {
	it("sends trimmed typed text on Enter and empties the editor", () => {
		const record = recorder();
		const editor = editorWith(record);
		editor.handleInput("  hello  ");
		editor.handleInput("\r");
		expect(record.prompts).toEqual(["hello"]);
		expect(editor.getText()).toBe("");
	});

	it("claims Ctrl+V for the clipboard instead of inserting it", () => {
		const record = recorder();
		const editor = editorWith(record);
		editor.handleInput("\u0016");
		expect(record.pastes).toBe(1);
		expect(editor.getText()).toBe("");
	});

	it("runs the configured action on the second Escape on an empty editor, and not on the first", () => {
		const record = recorder();
		record.doubleEscapeAction = "fork";
		const editor = editorWith(record);
		editor.handleInput("\u001b");
		expect(record.doubleEscapes).toEqual([]);
		editor.handleInput("\u001b");
		expect(record.doubleEscapes).toEqual(["fork"]);
		expect(record.detaches).toBe(0);
	});

	it("ignores double Escape when the setting disables it", () => {
		const record = recorder();
		record.doubleEscapeAction = "none";
		const editor = editorWith(record);
		editor.handleInput("\u001b");
		editor.handleInput("\u001b");
		expect(record.doubleEscapes).toEqual([]);
	});

	it("reports input history changes", () => {
		const record = recorder();
		const editor = editorWith(record);
		editor.addToHistory("first");
		editor.addToHistory("second");
		expect(record.histories.at(-1)).toEqual(["second", "first"]);
	});

	it("lets a paste hook consume dropped text", () => {
		const record = recorder();
		const editor = editorWith(record);
		editor.handleInput("\u001b[200~handled\u001b[201~");
		expect(record.pastedTexts).toEqual(["handled"]);
		expect(editor.getText()).toBe("");
	});

	it("restores the queue and aborts on Escape while streaming, without detaching", () => {
		const record = recorder();
		record.streaming = true;
		const editor = editorWith(record);
		editor.handleInput("\u001b");
		expect(record.restores).toEqual([{ abort: true }]);
		expect(record.detaches).toBe(0);
	});

	it("clears a ! command on Escape without detaching", () => {
		const record = recorder();
		const editor = editorWith(record);
		editor.handleInput("!ls");
		editor.handleInput("\u001b");
		expect(editor.getText()).toBe("");
		expect(record.detaches).toBe(0);
	});

	it("clears a non-empty prompt with the first Ctrl+C and detaches on the second", () => {
		const record = recorder();
		const editor = editorWith(record);
		editor.handleInput("draft");
		editor.handleInput("\u0003");
		expect(editor.getText()).toBe("");
		expect(record.detaches).toBe(0);
		editor.handleInput("\u0003");
		expect(record.detaches).toBe(1);
	});

	it("detaches on Ctrl+D when empty and leaves typed text alone", () => {
		const record = recorder();
		const editor = editorWith(record);
		editor.handleInput("abc");
		editor.handleInput("\u0004");
		expect(record.detaches).toBe(0);
		editor.setText("");
		editor.handleInput("\u0004");
		expect(record.detaches).toBe(1);
	});

	it("queues a follow-up on Alt+Enter while streaming and submits it otherwise", () => {
		const record = recorder();
		record.streaming = true;
		const editor = editorWith(record);
		editor.handleInput("next");
		editor.handleInput("\u001b\r");
		expect(record.followUps).toEqual(["next"]);
		expect(record.prompts).toEqual([]);
		expect(editor.getText()).toBe("");
		record.streaming = false;
		editor.handleInput("now");
		editor.handleInput("\u001b\r");
		expect(record.prompts).toEqual(["now"]);
	});

	it("routes the app keybindings to the client's actions", () => {
		const record = recorder();
		const editor = editorWith(record);
		editor.handleInput("\u000f");
		editor.handleInput("\u0014");
		editor.handleInput("\u001b[Z");
		editor.handleInput("\u0010");
		editor.handleInput("\u000c");
		expect(record.actions).toEqual([
			"tools.expand",
			"thinking.toggle",
			"thinking.cycle",
			"model.forward",
			"model.select",
		]);
	});
});
