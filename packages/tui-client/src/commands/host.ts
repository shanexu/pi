/**
 * What the command layer needs from the attach loop: protocol calls, the session's own command names, the
 * clipboard, and detach.
 */
import type { Command, CommandFor, CommandResultOf, CommandType } from "@earendil-works/pi-protocol";

export interface CommandHost {
	/** Sends a command and resolves with its protocol-typed data; rejects when the session reports failure. */
	call<K extends CommandType>(command: CommandFor<K>): Promise<CommandResultOf<K>>;
	/** Sends a command whose answer nobody waits for. */
	send(command: Command): void;
	/** Names of commands the session offers beyond the client's built-ins (extension, prompt, skill). */
	sessionCommands(): ReadonlySet<string>;
	/** Copies text to the terminal clipboard; false when no clipboard was reachable. */
	copyText(text: string): Promise<boolean>;
	/** Asks the user a yes/no question through the client's dialog layer. */
	confirm(title: string, message: string): Promise<boolean>;
	/** Ends this attach; the session server keeps running. */
	detach(): void;
}
