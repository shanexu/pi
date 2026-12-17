/**
 * What the command layer needs from the attach loop: protocol calls, the session's own command names, the
 * clipboard, and detach.
 */
import type { Command, CommandFor, CommandResultOf, CommandType } from "@earendil-works/pi-protocol";

export interface CommandCallOptions {
	timeoutMs?: number;
}

export interface CommandHost {
	/** Sends a command and resolves with its protocol-typed data; rejects when the session reports failure. */
	call<K extends CommandType>(command: CommandFor<K>, options?: CommandCallOptions): Promise<CommandResultOf<K>>;
	/** Sends a command whose answer nobody waits for. */
	send(command: Command): void;
	/** Names of commands the session offers beyond the client's built-ins (extension, prompt, skill). */
	sessionCommands(): ReadonlySet<string>;
	/** Copies text to the terminal clipboard; false when no clipboard was reachable. */
	copyText(text: string): Promise<boolean>;
	/** Asks the user a yes/no question through the client's dialog layer. */
	confirm(title: string, message: string): Promise<boolean>;
	/** Opens the model selector and resolves with a status line to show, if any. */
	selectModel(initialSearch?: string): Promise<string | undefined>;
	/** Opens the thinking level selector and resolves with a status line to show, if any. */
	selectThinkingLevel(): Promise<string | undefined>;
	/** Opens the scoped models selector and resolves when it closes. */
	selectScopedModels(): Promise<string | undefined>;
	/** Opens the theme selector and resolves with a status line to show, if any. */
	selectTheme(): Promise<string | undefined>;
	/** Opens the settings selector and resolves when it closes. */
	selectSettings(): Promise<string | undefined>;
	/** Opens the project trust selector and resolves with a status line, if any. */
	selectTrust(): Promise<string | undefined>;
	/** Opens the resume-session selector and resolves with a status line to show, if any. */
	selectSession(): Promise<string | undefined>;
	/** Opens the fork-from-message selector and resolves with a status line to show, if any. */
	selectFork(): Promise<string | undefined>;
	/** Opens the session tree selector and resolves with a status line to show, if any. */
	selectTree(initialSelectedId?: string): Promise<string | undefined>;
	/** Runs `/login`, optionally matching a provider reference directly. */
	login(providerRef?: string): Promise<void>;
	/** Runs `/logout` against the session's stored credentials. */
	logout(): Promise<void>;
	/** Re-applies client-local state (keybindings, settings, themes) after the session reloaded. */
	afterReload?(): Promise<void> | void;
	/** Runs `/bug`: collects a report description and delivers it through the session server. */
	bugReport(hint?: string): Promise<void>;
	/** Ends this attach; the session server keeps running. */
	detach(): void;
}
