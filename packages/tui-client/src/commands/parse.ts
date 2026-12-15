/**
 * Editor text split into what it is: a slash command, a bash line, a prompt, or nothing.
 */

export type ParsedInput =
	| { kind: "prompt"; text: string }
	| { kind: "slash"; name: string; args: string }
	| { kind: "bash"; command: string; excludesContext: boolean }
	| { kind: "empty" };

const SLASH_NAME = /^[A-Za-z0-9:_-]+/;

export function parseCommandInput(text: string): ParsedInput {
	const trimmed = text.trim();
	if (trimmed.length === 0) {
		return { kind: "empty" };
	}
	if (trimmed.startsWith("/")) {
		const match = SLASH_NAME.exec(trimmed.slice(1));
		if (match !== null) {
			return { kind: "slash", name: match[0], args: trimmed.slice(1 + match[0].length).trim() };
		}
	}
	if (trimmed.startsWith("!")) {
		const excludesContext = trimmed.startsWith("!!");
		const command = (excludesContext ? trimmed.slice(2) : trimmed.slice(1)).trim();
		if (command.length > 0) {
			return { kind: "bash", command, excludesContext };
		}
	}
	return { kind: "prompt", text: text };
}
