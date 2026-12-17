/**
 * The attached client's editor: the shared custom editor plus the client's submit, queue-edit and
 * detach keys.
 */

import type { KeybindingsManager, TUI } from "@earendil-works/pi-tui";
import { CustomEditor, type CustomEditorOptions } from "./components/custom-editor.ts";
import type { AppKeybinding } from "./keybindings.ts";
import { getEditorTheme } from "./theme/theme.ts";

/** Keys that act again after a second press, and the window that pairs them. */
const DOUBLE_KEY_WINDOW_MS = 500;

/** What the second Escape on an empty editor opens. */
export type DoubleEscapeAction = "tree" | "fork" | "none";

/** What the editor asks the client to do; the client owns the socket, state and notes. */
export interface ClientEditorHandlers {
	/** A prompt the user submitted; the editor is already emptied. */
	onPrompt(text: string): void;
	/** A follow-up queued for the running turn. */
	onFollowUp(text: string): void;
	/** Ctrl+V with an image on the clipboard. */
	onPasteImage(): void;
	/** Consumes pasted text (for example dropped image paths); return true to skip normal paste. */
	onPasteText?(text: string): boolean;
	/** Ctrl+C twice or Ctrl+D: leave the session, the server keeps running. */
	onDetach(): void;
	/** Escape twice on an empty editor, following the configured action. */
	getDoubleEscapeAction(): DoubleEscapeAction;
	onDoubleEscape(action: "tree" | "fork"): void;
	/** Moves the server's queued messages into the editor, aborting the running turn when asked. */
	onRestoreQueues(options: { abort?: boolean }): void;
	/** Whether the current turn is still streaming; Escape then restores the queue and aborts. */
	isStreaming(): boolean;
	/** Optional app-action handlers; absent actions fall through to the base editor. */
	actions?: Partial<Record<AppKeybinding, () => void>>;
	/** Called after a prompt enters the editor's history. */
	onHistoryChange?(history: readonly string[]): void;
}

/** The attached client's editor with the shared editor's Emacs-style keys and app bindings. */
export class ClientEditor extends CustomEditor {
	private readonly handlers: ClientEditorHandlers;
	private lastEscapeAt = 0;
	private lastInterruptAt = 0;

	constructor(
		tui: TUI,
		keybindings: KeybindingsManager,
		handlers: ClientEditorHandlers,
		options?: CustomEditorOptions,
	) {
		super(tui, getEditorTheme(), keybindings, options);
		this.handlers = handlers;
		this.onSubmit = (text) => {
			const prompt = text.trim();
			if (prompt.length > 0) this.handlers.onPrompt(prompt);
			this.setText("");
		};
		this.onPasteImage = () => this.handlers.onPasteImage();
		this.onCtrlD = () => this.handlers.onDetach();
		this.onEscape = () => this.handleEscape();
		this.onAction("app.message.followUp", () => this.handleFollowUp());
		this.onAction("app.clear", () => this.handleCtrlC());
		for (const [action, handler] of Object.entries(handlers.actions ?? {})) {
			if (handler !== undefined) this.onAction(action as AppKeybinding, handler);
		}
	}

	override addToHistory(text: string): void {
		super.addToHistory(text);
		this.handlers.onHistoryChange?.(this.getHistory());
	}

	protected override handlePastedText(text: string): boolean {
		return this.handlers.onPasteText?.(text) ?? false;
	}

	private handleEscape(): void {
		if (this.handlers.isStreaming()) {
			this.handlers.onRestoreQueues({ abort: true });
			return;
		}
		if (this.getText().trimStart().startsWith("!")) {
			this.setText("");
			return;
		}
		if (this.getText().trim().length > 0) return;
		const action = this.handlers.getDoubleEscapeAction();
		if (action === "none") return;
		const now = Date.now();
		if (now - this.lastEscapeAt <= DOUBLE_KEY_WINDOW_MS) {
			this.lastEscapeAt = 0;
			this.handlers.onDoubleEscape(action);
			return;
		}
		this.lastEscapeAt = now;
	}

	private handleCtrlC(): void {
		const now = Date.now();
		if (now - this.lastInterruptAt < DOUBLE_KEY_WINDOW_MS) {
			this.lastInterruptAt = 0;
			this.handlers.onDetach();
			return;
		}
		this.lastInterruptAt = now;
		if (this.getText().length > 0) this.setText("");
	}

	private handleFollowUp(): void {
		const text = this.getExpandedText().trim();
		if (text.length === 0) return;
		if (this.handlers.isStreaming()) {
			this.addToHistory(text);
			this.setText("");
			this.handlers.onFollowUp(text);
			return;
		}
		this.onSubmit?.(text);
	}
}
