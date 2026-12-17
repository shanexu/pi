/**
 * Builds the snapshot a client receives when it attaches to a running session.
 *
 * The snapshot is the session as the client must render it: entries the client does not render are
 * dropped, image bytes become blob references, and the running turn comes from the in-flight tracker.
 */
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { SessionState, WireEntry, WireToolResult } from "@earendil-works/pi-protocol";
import type { BlobStore } from "../../core/blob-store.ts";
import { mapImages, mapMessageImages } from "../../core/message-images.ts";
import type { SessionEntry } from "../../core/session-manager.ts";
import type { InFlightTracker } from "./inflight.ts";
import { type NoticeSessionSource, snapshotNotices } from "./notices.ts";

/** What the builder needs from a session; AgentSession satisfies it without a cast. */
export interface SessionStateSource extends NoticeSessionSource {
	sessionId: string;
	sessionFile: string | undefined;
	sessionName: string | undefined;
	model: { provider: string; id: string } | undefined;
	thinkingLevel: ThinkingLevel;
	isStreaming: boolean;
	getSteeringMessages(): readonly string[];
	getFollowUpMessages(): readonly string[];
	sessionManager: { getEntries(): SessionEntry[]; getCwd(): string };
}

/** The wire form of one entry, or undefined for entries a client does not render. */
export function toWireEntry(entry: SessionEntry, blobs?: BlobStore): WireEntry | undefined {
	const base = { id: entry.id, parentId: entry.parentId, timestamp: entry.timestamp };
	switch (entry.type) {
		case "message": {
			const message = blobs
				? mapMessageImages(entry.message, (content) => mapImages(content, (block) => blobs.externalize(block)))
				: entry.message;
			return { ...base, type: "message", message };
		}
		case "thinking_level_change":
			// The entry stores the name as a string for migration safety; only a ThinkingLevel is ever written.
			return { ...base, type: "thinking_level_change", thinkingLevel: entry.thinkingLevel as ThinkingLevel };
		case "model_change":
			return { ...base, type: "model_change", provider: entry.provider, modelId: entry.modelId };
		case "compaction":
			return { ...base, type: "compaction", summary: entry.summary, tokensBefore: entry.tokensBefore };
		case "branch_summary":
			return { ...base, type: "branch_summary", fromId: entry.fromId, summary: entry.summary };
		case "custom":
			return { ...base, type: "custom", customType: entry.customType, data: entry.data };
		case "custom_message": {
			const content =
				typeof entry.content === "string" || !blobs
					? entry.content
					: mapImages(entry.content, (block) => blobs.externalize(block));
			return {
				...base,
				type: "custom_message",
				customType: entry.customType,
				content,
				...(entry.details === undefined ? {} : { details: entry.details }),
				display: entry.display,
			};
		}
		default:
			// usage, label, session_info and context_edit exist for persistence and tooling, not for rendering.
			return undefined;
	}
}

export function buildSessionState(
	session: SessionStateSource,
	inFlight: InFlightTracker,
	blobs: BlobStore,
): SessionState {
	const entries: WireEntry[] = [];
	const notices = snapshotNotices(session);
	for (const entry of session.sessionManager.getEntries()) {
		const wire = toWireEntry(entry, blobs);
		if (wire) entries.push(wire);
		const notice = notices.get(entry.id);
		if (notice) {
			entries.push({
				id: `${entry.id}:notice:${notice.kind}`,
				parentId: entry.id,
				timestamp: entry.timestamp,
				type: "notice",
				notice,
			});
		}
	}

	const state: SessionState = {
		session: {
			id: session.sessionId,
			cwd: session.sessionManager.getCwd(),
			file: session.sessionFile,
			name: session.sessionName,
		},
		thinkingLevel: session.thinkingLevel,
		entries,
		queue: { steering: [...session.getSteeringMessages()], followUp: [...session.getFollowUpMessages()] },
		isStreaming: session.isStreaming,
	};
	if (session.model) state.model = { provider: session.model.provider, id: session.model.id };
	const inFlightState = inFlight.toState();
	if (inFlightState) {
		const message = inFlightState.message
			? mapMessageImages(inFlightState.message, (content) => mapImages(content, (block) => blobs.externalize(block)))
			: undefined;
		const tools = inFlightState.tools.map((tool) => {
			const partialResult = tool.partialResult ? externalizeToolResult(tool.partialResult, blobs) : undefined;
			return partialResult ? { ...tool, partialResult } : tool;
		});
		state.inFlight = { ...inFlightState, ...(message ? { message } : {}), tools };
	}
	return state;
}

/** Replaces the image bytes in a tool's partial result with blob references, keeping its text and details. */
function externalizeToolResult(result: WireToolResult, blobs: BlobStore): WireToolResult {
	return {
		...result,
		content: mapImages(result.content, (block) => blobs.externalize(block)),
	};
}
