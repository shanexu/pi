/**
 * Session events as they go on the wire: image bytes become blob references, one event each.
 *
 * The session emits `SessionEntry` entries and messages with inline base64; a client must see the
 * same references the snapshot carries, or an image would arrive twice in two forms.
 */
import type { SessionEvent } from "@earendil-works/pi-protocol";
import type { AgentSessionEvent } from "../../core/agent-session.ts";
import type { BlobStore } from "../../core/blob-store.ts";
import { type ImageBearingContent, mapImages, mapMessageImages } from "../../core/message-images.ts";
import { toWireEntry } from "./snapshot.ts";

/** The event in its wire form, or undefined when it carries nothing a client renders. */
export function toWireEvent(event: AgentSessionEvent, blobs: BlobStore): SessionEvent | undefined {
	switch (event.type) {
		case "message_start":
		case "message_update":
		case "message_end":
			return { ...event, message: mapMessageImages(event.message, (content) => externalize(content, blobs)) };
		case "entry_appended": {
			const entry = toWireEntry(event.entry, blobs);
			return entry ? { ...event, entry } : undefined;
		}
		case "tool_execution_update":
			return { ...event, partialResult: externalizePartialResult(event.partialResult, blobs) };
		default:
			return event;
	}
}

function externalize(content: ImageBearingContent, blobs: BlobStore): ImageBearingContent {
	return mapImages(content, (block) => blobs.externalize(block));
}

/**
 * A tool result arrives as `any` from the agent loop; only its content array can hold images.
 * Blobs are written here rather than by tools so every tool result reaches a client the same way.
 */
function externalizePartialResult(result: unknown, blobs: BlobStore): unknown {
	if (typeof result !== "object" || result === null || !("content" in result)) return result;
	const { content } = result;
	if (!Array.isArray(content)) return result;
	return { ...result, content: externalize(content as ImageBearingContent, blobs) };
}
