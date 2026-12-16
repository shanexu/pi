/** What a truncated bash execution says about its full output: where it is, or why it could not be saved. */
export function bashTruncationNote(msg: { fullOutputPath?: string; fullOutputError?: string }): string {
	if (msg.fullOutputPath) return `Output truncated. Full output: ${msg.fullOutputPath}`;
	if (msg.fullOutputError) return `Output truncated. Could not save the full output: ${msg.fullOutputError}`;
	return "Output truncated";
}
