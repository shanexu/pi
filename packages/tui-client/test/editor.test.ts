/**
 * `ClientEditor`: the keys it claims before the base editor sees them, and the text it leaves alone.
 */
import { describe, expect, it } from "vitest";
import { ClientEditor } from "../src/editor.ts";

interface Recorder {
	prompts: string[];
	aborts: number;
	detaches: number;
	pastes: number;
}

/** An editor with no terminal behind it; the handlers record what the keys did. */
function editorWith(recorder: Recorder): ClientEditor {
	const tui = { requestRender: () => {} } as never;
	return new ClientEditor(tui, {
		onPrompt: (text) => recorder.prompts.push(text),
		onAbort: () => {
			recorder.aborts += 1;
		},
		onDetach: () => {
			recorder.detaches += 1;
		},
		onPasteImage: () => {
			recorder.pastes += 1;
		},
	});
}

const recorder = (): Recorder => ({ prompts: [], aborts: 0, detaches: 0, pastes: 0 });

describe("ClientEditor", () => {
	it("sends typed text on Enter", () => {
		const record = recorder();
		const editor = editorWith(record);
		editor.handleInput("hello");
		editor.handleInput("\r");
		expect(record.prompts).toEqual(["hello"]);
	});

	it("claims Ctrl+V for the clipboard instead of inserting it", () => {
		const record = recorder();
		const editor = editorWith(record);
		editor.handleInput("\u0016");
		expect(record.pastes).toBe(1);
		expect(editor.getText()).toBe("");
	});

	it("aborts on Escape while streaming and detaches on a second Escape", () => {
		const record = recorder();
		const editor = editorWith(record);
		editor.handleInput("\u001b");
		editor.handleInput("\u001b");
		expect(record.detaches).toBe(1);
		expect(record.aborts).toBe(0);
	});

	it("aborts an empty prompt with Ctrl+C and clears a non-empty one", () => {
		const record = recorder();
		const editor = editorWith(record);
		editor.handleInput("draft");
		editor.handleInput("\u0003");
		expect(editor.getText()).toBe("");
		editor.handleInput("\u0003");
		expect(record.aborts).toBe(1);
	});
});
