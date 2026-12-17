/**
 * A command available for invocation via prompt, as `get_commands` reports it.
 */

/** Where a command's owning resource was loaded from. */
export interface CommandSource {
	path: string;
	source: string;
	scope: "user" | "project" | "temporary";
	origin: "package" | "top-level";
	baseDir?: string;
	changelogPath?: string;
}

export interface SlashCommand {
	/** Command name (without leading slash). */
	name: string;
	/** Human-readable description. */
	description?: string;
	/** Argument usage hint shown in autocomplete. */
	argumentHint?: string;
	/** What kind of command this is. */
	source: "extension" | "prompt" | "skill";
	/** Source metadata for the owning resource. */
	sourceInfo: CommandSource;
}

/** One item returned for a command argument completion. */
export interface WireAutocompleteItem {
	value: string;
	label: string;
	description?: string;
}
