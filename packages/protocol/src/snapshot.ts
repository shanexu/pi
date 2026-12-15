/**
 * The state a client needs to render a session at attach time, before it starts consuming events.
 */
import type { AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";

export interface WireEntryBase {
	id: string;
	parentId: string | null;
	timestamp: string;
}

/** The entry variants a client renders; the server drops the ones that exist only for persistence. */
export type WireEntry =
	| (WireEntryBase & { type: "message"; message: AgentMessage })
	| (WireEntryBase & { type: "thinking_level_change"; thinkingLevel: ThinkingLevel })
	| (WireEntryBase & { type: "model_change"; provider: string; modelId: string })
	| (WireEntryBase & { type: "compaction"; summary: string; tokensBefore: number })
	| (WireEntryBase & { type: "branch_summary"; fromId: string; summary: string })
	| (WireEntryBase & {
			type: "custom_message";
			customType: string;
			content: string | (TextContent | ImageContent)[];
			display: boolean;
	  });

export interface InFlightTool {
	toolCallId: string;
	toolName: string;
	text: string;
}

export interface InFlightState {
	/** Absent while tools of a finished assistant message run. */
	message?: AgentMessage;
	contentIndex: number;
	tools: InFlightTool[];
}

export interface SessionState {
	session: { id: string; cwd: string; file?: string; name?: string };
	model?: { provider: string; id: string };
	thinkingLevel: ThinkingLevel;
	entries: WireEntry[];
	queue: { steering: string[]; followUp: string[] };
	isStreaming: boolean;
	inFlight?: InFlightState;
}
