/**
 * The slash commands the attached client knows, and which of them it can run. One table so `/help` cannot
 * drift from the dispatch in `execute.ts`.
 */

export interface ClientSlashCommand {
	name: string;
	description: string;
	argumentHint?: string;
	/** False when the command exists in the interactive mode but the attached client cannot run it yet. */
	supported: boolean;
}

export const CLIENT_SLASH_COMMANDS: ReadonlyArray<ClientSlashCommand> = [
	{ name: "help", description: "List the commands this client can run", supported: true },
	{
		name: "model",
		description: "Select model",
		argumentHint: "<provider/model>",
		supported: true,
	},
	{ name: "thinking", description: "Set thinking level", argumentHint: "<level>", supported: true },
	{ name: "theme", description: "Change the color theme", supported: true },
	{ name: "compact", description: "Manually compact the session context", supported: true },
	{ name: "new", description: "Start a new session", supported: true },
	{ name: "name", description: "Set session display name", argumentHint: "<name>", supported: true },
	{ name: "session", description: "Show session info", supported: true },
	{ name: "status", description: "Show session statistics", supported: true },
	{ name: "export", description: "Export session (HTML default, or specify path: .html/.jsonl)", supported: true },
	{ name: "copy", description: "Copy last agent message to clipboard", supported: true },
	{ name: "quit", description: "Detach from the session", supported: true },
	{ name: "settings", description: "Open settings menu", supported: false },
	{ name: "tree", description: "Navigate session tree (switch branches)", supported: false },
	{ name: "scoped-models", description: "Enable/disable models for Ctrl+P cycling", supported: true },
	{ name: "import", description: "Import a JSONL session", supported: true },
	{ name: "share", description: "Share session", supported: false },
	{ name: "bug", description: "Report a bug", argumentHint: "<description>", supported: false },
	{ name: "changelog", description: "Show changelog entries", supported: true },
	{ name: "hotkeys", description: "Show all keyboard shortcuts", supported: true },
	{ name: "fork", description: "Create a new fork from a previous user message", supported: false },
	{ name: "clone", description: "Duplicate the current session at the current position", supported: true },
	{ name: "trust", description: "Save project trust decision", supported: false },
	{ name: "login", description: "Configure provider authentication", argumentHint: "<provider>", supported: false },
	{ name: "logout", description: "Remove provider authentication", supported: false },
	{ name: "resume", description: "Resume another session", supported: false },
	{ name: "reload", description: "Reload keybindings, extensions, skills and themes", supported: true },
];
