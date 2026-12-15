/**
 * The prompt editor of an attached client: Enter sends, Escape aborts or, twice, detaches, Ctrl+D detaches.
 */
import { Editor, KeybindingsManager, type TUI } from "@earendil-works/pi-tui";
import { APP_KEYBINDINGS } from "./keybindings.ts";
import { getEditorTheme } from "./theme/theme.ts";

/** The two ways Escape can end the attachment, and the prompt it sends. */
export interface ClientEditorHandlers {
	onPrompt: (text: string) => void;
	onAbort: () => void;
	onDetach: () => void;
	onPasteImage: () => void;
}

const DETACH_AFTER_SECOND_ESCAPE_MS = 600;

/** An editor whose Escape means abort while the session streams and detach when pressed twice. */
export class ClientEditor extends Editor {
	private readonly keybindings: KeybindingsManager;
	private readonly handlers: ClientEditorHandlers;
	private lastEscapeAt = 0;

	constructor(tui: TUI, handlers: ClientEditorHandlers) {
		super(tui, getEditorTheme());
		this.keybindings = new KeybindingsManager(APP_KEYBINDINGS);
		this.handlers = handlers;
		this.onSubmit = (text: string) => {
			const prompt = text.trim();
			if (prompt.length > 0) {
				this.handlers.onPrompt(prompt);
			}
			this.setText("");
		};
	}

	override handleInput(data: string): void {
		if (this.keybindings.matches(data, "app.interrupt")) {
			const now = Date.now();
			if (this.getText().length > 0) {
				this.setText("");
				this.lastEscapeAt = 0;
				return;
			}
			if (now - this.lastEscapeAt <= DETACH_AFTER_SECOND_ESCAPE_MS) {
				this.handlers.onDetach();
				return;
			}
			this.lastEscapeAt = now;
			return;
		}
		if (this.keybindings.matches(data, "app.clipboard.pasteImage")) {
			this.handlers.onPasteImage();
			return;
		}
		if (this.keybindings.matches(data, "app.exit") && this.getText().length === 0) {
			this.handlers.onDetach();
			return;
		}
		if (this.keybindings.matches(data, "app.clear")) {
			if (this.getText().length > 0) {
				this.setText("");
			} else {
				this.handlers.onAbort();
			}
			return;
		}
		super.handleInput(data);
	}
}
