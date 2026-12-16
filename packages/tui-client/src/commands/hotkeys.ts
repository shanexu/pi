/**
 * Text for `/hotkeys`: the client's key bindings in the groups the interactive mode lists.
 */
import { keyDisplayText } from "../components/keybinding-hints.ts";

export function hotkeysText(): string {
	const key = (binding: Parameters<typeof keyDisplayText>[0]): string => keyDisplayText(binding);
	const lines = [
		"Keyboard Shortcuts",
		"",
		"Navigation",
		`  ${key("tui.editor.cursorUp")} / ${key("tui.editor.cursorDown")} / ${key("tui.editor.cursorLeft")} / ${key("tui.editor.cursorRight")} — Move cursor / browse history`,
		`  ${key("tui.editor.cursorWordLeft")} / ${key("tui.editor.cursorWordRight")} — Move by word`,
		`  ${key("tui.editor.cursorLineStart")} — Start of line`,
		`  ${key("tui.editor.cursorLineEnd")} — End of line`,
		`  ${key("tui.editor.jumpForward")} — Jump forward to character`,
		`  ${key("tui.editor.jumpBackward")} — Jump backward to character`,
		`  ${key("tui.editor.pageUp")} / ${key("tui.editor.pageDown")} — Scroll by page`,
		"",
		"Editing",
		`  ${key("tui.input.submit")} — Send message`,
		`  ${key("tui.input.newLine")} — New line${process.platform === "win32" ? " (Ctrl+Enter on Windows Terminal)" : ""}`,
		`  ${key("tui.editor.deleteWordBackward")} — Delete word backwards`,
		`  ${key("tui.editor.deleteWordForward")} — Delete word forwards`,
		`  ${key("tui.editor.deleteToLineStart")} — Delete to start of line`,
		`  ${key("tui.editor.deleteToLineEnd")} — Delete to end of line`,
		`  ${key("tui.editor.yank")} — Paste the most-recently-deleted text`,
		`  ${key("tui.editor.yankPop")} — Cycle through the deleted text after pasting`,
		`  ${key("tui.editor.undo")} — Undo`,
		`  ${key("tui.input.tab")} — Path completion / accept autocomplete`,
		`  ${key("tui.select.cancel")} — Cancel autocomplete`,
		"",
		"Other",
		`  ${key("app.interrupt")} — Abort streaming or running bash command`,
		`  ${key("app.clear")} — Clear editor (first) / exit (second)`,
		`  ${key("app.exit")} — Exit (when editor is empty)`,
		`  ${key("app.suspend")} — Suspend to background`,
		`  ${key("app.thinking.cycle")} — Cycle thinking level`,
		`  ${key("app.model.cycleForward")} / ${key("app.model.cycleBackward")} — Cycle models`,
		`  ${key("app.model.select")} — Open model selector`,
		`  ${key("app.tools.expand")} — Toggle tool output expansion`,
		`  ${key("app.thinking.toggle")} — Toggle thinking block visibility`,
		`  ${key("app.editor.external")} — Edit message in external editor`,
		`  ${key("app.message.copy")} — Copy selection or last assistant message`,
		`  ${key("app.message.followUp")} — Queue follow-up message`,
		`  ${key("app.message.dequeue")} — Restore queued messages`,
		`  ${key("app.clipboard.pasteImage")} — Paste files on macOS, images, or text from clipboard`,
		"  / — Slash commands",
		"  ! — Run bash command",
		"  !! — Run bash command (excluded from context)",
	];
	return lines.join("\n");
}
