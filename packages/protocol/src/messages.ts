/**
 * Message shapes the agent adds to its own union. The agent core only knows provider messages; bash
 * executions, extension messages, branch summaries and compaction summaries are appended to history
 * as messages too, and a client that renders history must know all four.
 */
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";

/** A bash execution started with `!` and stored in history. */
export interface BashExecutionMessage {
	role: "bashExecution";
	command: string;
	output: string;
	exitCode: number | undefined;
	cancelled: boolean;
	truncated: boolean;
	fullOutputPath?: string;
	/** Why the full output could not be saved, when it was truncated. */
	fullOutputError?: string;
	timestamp: number;
	/** Excluded from the model's context when true (`!!` prefix). */
	excludeFromContext?: boolean;
}

/** A message an extension injected with `sendMessage()`. */
export interface CustomMessage<T = unknown> {
	role: "custom";
	customType: string;
	content: string | (TextContent | ImageContent)[];
	display: boolean;
	details?: T;
	timestamp: number;
}

/** The summary that replaces history when the conversation came back from a branch. */
export interface BranchSummaryMessage {
	role: "branchSummary";
	summary: string;
	fromId: string | null;
	timestamp: number;
}

/** The summary that replaces history after a compaction. */
export interface CompactionSummaryMessage {
	role: "compactionSummary";
	summary: string;
	tokensBefore: number;
	timestamp: number;
}

declare module "@earendil-works/pi-agent-core" {
	interface CustomAgentMessages {
		bashExecution: BashExecutionMessage;
		custom: CustomMessage;
		branchSummary: BranchSummaryMessage;
		compactionSummary: CompactionSummaryMessage;
	}
}
