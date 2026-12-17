/**
 * The editor's `@` completion end to end: a real `fd` walk fills the visible list.
 */

import { fileURLToPath } from "node:url";
import { CombinedAutocompleteProvider, TuiMainScreen } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { ClientEditor } from "../src/editor.ts";
import { KeybindingsManager } from "../src/keybindings-manager.ts";
import { initTheme } from "../src/theme/theme.ts";

/** The repo root; the test completes real paths under it. */
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const noop = () => {};

describe("editor @ completion", () => {
	it("lists files the fd walk finds", async () => {
		initTheme(undefined, false);
		const terminal = new VirtualTerminal(100, 20);
		const tui = new TuiMainScreen(terminal, false);
		const editor = new ClientEditor(tui, new KeybindingsManager(), {
			onPrompt: noop,
			onFollowUp: noop,
			onDetach: noop,
			onPasteImage: noop,
			onRestoreQueues: noop,
			getDoubleEscapeAction: () => "tree",
			onDoubleEscape: noop,
			isStreaming: () => false,
		});
		editor.setAutocompleteProvider(new CombinedAutocompleteProvider([], REPO_ROOT, "fd"));
		tui.addChild(editor);
		tui.setFocus(editor);
		tui.start();
		for (const character of "@packages/tui") editor.handleInput(character);
		await new Promise((resolve) => setTimeout(resolve, 500));
		await terminal.flush();
		expect(terminal.getViewport().join("\n")).toContain("packages/tui");
		tui.stop();
	});
});
