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

/** A transcript notice derived by the server from session state and user settings. */
export type WireNotice =
	| { kind: "cache_warm"; cost: number; note?: string }
	| { kind: "cache_miss"; text: string }
	| { kind: "reasoning_drop"; text: string }
	| { kind: "compaction_cost"; text: string }
	| { kind: "new_version"; text: string }
	| { kind: "package_update"; text: string };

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
			details?: unknown;
			display: boolean;
	  })
	| (WireEntryBase & {
			type: "custom";
			customType: string;
			data?: unknown;
	  })
	| (WireEntryBase & { type: "notice"; notice: WireNotice });

/** A tool result or partial result as it rides the wire: its blocks plus the details a renderer reads. */
export interface WireToolResult {
	content: (TextContent | ImageContent)[];
	details?: unknown;
	isError?: boolean;
	durationMs?: number;
}

export interface InFlightTool {
	toolCallId: string;
	toolName: string;
	/** The validated call arguments the call renderer draws. */
	args?: unknown;
	/** The latest partial result while the tool runs; absent until the first update. */
	partialResult?: WireToolResult;
	/** The partial result's text blocks joined, for renderers that show plain text. */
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
