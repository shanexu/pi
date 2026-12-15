/**
 * Image blocks inside message content: the one narrowing shared by session persistence and the
 * snapshot, which both replace inline image data with blob references.
 */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";

export type ImageBearingContent = (TextContent | ImageContent)[];

/** Applies `map` to the image blocks of a content array, keeping identity when nothing changed. */
export function mapImages(
	content: ImageBearingContent,
	map: (block: ImageContent) => ImageContent,
): ImageBearingContent {
	let changed = false;
	const blocks = content.map((block) => {
		if (block.type !== "image") return block;
		const next = map(block);
		changed ||= next !== block;
		return next;
	});
	return changed ? blocks : content;
}

/** Applies `map` to a user or tool result message's images; other roles carry no image blocks. */
export function mapMessageImages(
	message: AgentMessage,
	map: (content: ImageBearingContent) => ImageBearingContent,
): AgentMessage {
	if (message.role !== "user" && message.role !== "toolResult") return message;
	if (typeof message.content === "string") return message;
	const content = map(message.content);
	return content === message.content ? message : { ...message, content };
}
