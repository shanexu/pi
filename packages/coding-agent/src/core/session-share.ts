/**
 * Trailing session entries that carry presentation metadata (system prompt and tool schemas) for
 * consumers of exported session JSONL, such as the Radius share viewer and bug reports.
 */
import * as crypto from "node:crypto";
import type { AgentSession } from "./agent-session.ts";

/** Trailing `pi.share` entry carrying the system prompt and tool schemas for the session viewer. */
export function createShareTrailingEntries(
	session: AgentSession,
	parentId: string | null,
	timestamp: string,
): object[] {
	return [
		{
			type: "custom",
			customType: "pi.share",
			id: crypto.randomUUID().slice(0, 8),
			parentId,
			timestamp,
			data: {
				systemPrompt: session.state.systemPrompt,
				tools: session.state.tools.map((tool) => ({
					name: tool.name,
					description: tool.description,
					parameters: tool.parameters,
				})),
			},
		},
	];
}
