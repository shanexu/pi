/**
 * Wire shapes for session data: the persisted entries a client reads through get_entries and get_tree,
 * plus the statistics, bash and compaction results other commands return.
 */
import type { AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type {
	Api,
	AssistantMessage,
	ImageContent,
	Model,
	SystemMessage,
	TextContent,
	ToolResultMessage,
	Usage,
	UserMessage,
} from "@earendil-works/pi-ai";
import type { CustomMessage } from "./messages.ts";
import type { WireCacheWarmingMode } from "./settings.ts";

export interface WireSessionEntryBase {
	type: string;
	id: string;
	parentId: string | null;
	timestamp: string;
}

export interface WireMessageEntry extends WireSessionEntryBase {
	type: "message";
	message: AgentMessage;
}

export interface WireThinkingLevelChangeEntry extends WireSessionEntryBase {
	type: "thinking_level_change";
	thinkingLevel: string;
}

export interface WireModelChangeEntry extends WireSessionEntryBase {
	type: "model_change";
	provider: string;
	modelId: string;
}

export interface WireUsageEntry extends WireSessionEntryBase {
	type: "usage";
	kind: string;
	provider: string;
	model: string;
	usage: Usage;
	note?: string;
}

export interface WireCompactionEntry<T = unknown> extends WireSessionEntryBase {
	type: "compaction";
	summary: string;
	firstKeptEntryId: string;
	tokensBefore: number;
	details?: T;
	usage?: Usage;
	fromHook?: boolean;
	systemMessage?: SystemMessage;
}

export interface WireBranchSummaryEntry<T = unknown> extends WireSessionEntryBase {
	type: "branch_summary";
	fromId: string;
	summary: string;
	details?: T;
	usage?: Usage;
	fromHook?: boolean;
}

export interface WireCustomEntry<T = unknown> extends WireSessionEntryBase {
	type: "custom";
	customType: string;
	data?: T;
}

export interface WireLabelEntry extends WireSessionEntryBase {
	type: "label";
	targetId: string;
	label: string | undefined;
}

export interface WireSessionInfoEntry extends WireSessionEntryBase {
	type: "session_info";
	name?: string;
}

export interface WireCustomMessageEntry<T = unknown> extends WireSessionEntryBase {
	type: "custom_message";
	customType: string;
	content: string | (TextContent | ImageContent)[];
	details?: T;
	display: boolean;
}

/** Content an append-only context edit may replace without changing message metadata. */
export type WireEditableContent =
	| UserMessage["content"]
	| AssistantMessage["content"]
	| ToolResultMessage["content"]
	| CustomMessage["content"];

export interface WireContextEditEntry extends WireSessionEntryBase {
	type: "context_edit";
	targetId: string;
	replacement: { content: WireEditableContent } | null;
}

/** One entry of a session file, as the session APIs return it. */
export type WireSessionEntry =
	| WireMessageEntry
	| WireThinkingLevelChangeEntry
	| WireModelChangeEntry
	| WireUsageEntry
	| WireCompactionEntry
	| WireBranchSummaryEntry
	| WireCustomEntry
	| WireCustomMessageEntry
	| WireContextEditEntry
	| WireLabelEntry
	| WireSessionInfoEntry;

/** A node of the session tree: one entry and its descendants. */
export interface WireSessionTreeNode {
	entry: WireSessionEntry;
	children: WireSessionTreeNode[];
	label?: string;
	labelTimestamp?: string;
}

/** Context-window usage estimated for the latest request. */
export interface WireContextUsage {
	tokens: number | null;
	contextWindow: number;
	percent: number | null;
}

/** Counts and billable totals over every entry of a session. */
export interface WireSessionStats {
	sessionFile: string | undefined;
	sessionId: string;
	userMessages: number;
	assistantMessages: number;
	toolCalls: number;
	toolResults: number;
	totalMessages: number;
	tokens: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		total: number;
	};
	cost: number;
	contextUsage?: WireContextUsage;
	/** Additional session statistics the /session view shows; optional for older servers. */
	sessionName?: string;
	entryCount?: number;
	leafId?: string | null;
	latestCacheHitRate?: number;
	autoCompactionEnabled?: boolean;
	autoRetryEnabled?: boolean;
	cacheWarmingMode?: WireCacheWarmingMode;
	cacheWarmingStatus?: string;
	cacheWaste?: { missedTokens: number; missCount: number; missedCost: number };
	usageBreakdown?: { key: string; cost: number; tokens: number }[];
}

/** The result of a user-initiated bash command. */
export interface WireBashResult {
	output: string;
	exitCode: number | undefined;
	cancelled: boolean;
	truncated: boolean;
	fullOutputPath?: string;
	fullOutputError?: string;
}

/** One stored session the session selector lists. */
export interface WireSessionInfo {
	path: string;
	id: string;
	cwd: string;
	name?: string;
	parentSessionPath?: string;
	created: string;
	modified: string;
	messageCount: number;
	firstMessage: string;
	allMessagesText: string;
}

/** The result of deleting a session file. */
export interface WireDeleteSessionResult {
	ok: boolean;
	method: "trash" | "unlink";
	error?: string;
}

/** The result of navigating the session tree: the text the user may edit and whether it was cancelled. */
export interface WireTreeNavigationOutcome {
	editorText?: string;
	cancelled: boolean;
	aborted?: boolean;
}

/** The live fields of a session that get_state reports. */
export interface WireSessionRuntimeState {
	model?: Model<Api>;
	thinkingLevel: ThinkingLevel;
	isStreaming: boolean;
	isCompacting: boolean;
	steeringMode: "all" | "one-at-a-time";
	followUpMode: "all" | "one-at-a-time";
	sessionFile?: string;
	sessionId: string;
	sessionName?: string;
	autoCompactionEnabled: boolean;
	messageCount: number;
	pendingMessageCount: number;
}
