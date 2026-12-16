/**
 * Parsing for the skill block a user message carries: a `<skill ...>` header wraps the skill's text and the
 * optional words the user typed alongside it.
 */
import type { ParsedSkillBlock } from "./render/types.ts";

export type { ParsedSkillBlock };

/** Parses a skill block from message text; returns null when the text is not one. */
export function parseSkillBlock(text: string): ParsedSkillBlock | null {
	const match = text.match(/^<skill name="([^"]+)" location="([^"]+)">\n([\s\S]*?)\n<\/skill>(?:\n\n([\s\S]+))?$/);
	if (!match) return null;
	return {
		name: match[1],
		location: match[2],
		content: match[3],
		userMessage: match[4]?.trim() || undefined,
	};
}
