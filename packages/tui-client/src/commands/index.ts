/** The editor's command layer: parsing, the command table, the host seam, and dispatch. */
export { CLIENT_SLASH_COMMANDS, type ClientSlashCommand } from "./builtin.ts";
export { type CommandOutcome, executeCommand } from "./execute.ts";
export type { CommandHost } from "./host.ts";
export { type ParsedInput, parseCommandInput } from "./parse.ts";
