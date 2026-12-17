/**
 * The data each client command answers with, as the wire defines it. Both the server that fills a
 * response and the client that reads it refer to this map, so a response shape is declared once.
 */
import type { AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { WireAuthResult, WireLoginProvider, WireLogoutProvider } from "./auth.ts";
import type {
	WireBugReportContext,
	WireBugReportDeliveryResult,
	WireBugReportPrepared,
	WireBugReportSummary,
} from "./bug-report.ts";
import type { Command, CommandType } from "./commands.ts";
import type { WireCompactionResult } from "./events.ts";
import type { FooterState } from "./footer.ts";
import type { WireModel } from "./model.ts";
import type {
	WireBashResult,
	WireDeleteSessionResult,
	WireSessionEntry,
	WireSessionInfo,
	WireSessionRuntimeState,
	WireSessionStats,
	WireSessionTreeNode,
	WireTreeNavigationOutcome,
} from "./session.ts";
import type { WireSettings, WireThemeState } from "./settings.ts";
import type { SlashCommand, WireAutocompleteItem } from "./slash-command.ts";
import type { StartupState } from "./startup.ts";
import type { WireTrustState } from "./trust.ts";

export type { WireModel } from "./model.ts";

/** How a prompt was dispatched: started a turn, queued behind one, or handled as a command. */
export type PromptDisposition = "handled" | "queued" | "started";
/** How input sent while a turn was streaming was handled. */
export type QueuedInputDisposition = "handled" | "queued";

/** One model in the session's scoped model list. */
export interface WireScopedModel {
	model: WireModel;
	thinkingLevel?: ThinkingLevel;
}

/** What the scoped models selector shows and change_scoped_models updates. */
export interface WireScopedModelsState {
	availableModels: WireModel[];
	enabledModelIds: string[] | null;
	sessionScopedModels: WireScopedModel[];
}

/** One model a cycle_model step moved to. */
export interface WireModelCycle {
	model: WireModel;
	thinkingLevel: ThinkingLevel;
	isScoped: boolean;
}

/** One thinking-level step cycle_thinking_level moved to. */
export interface WireThinkingLevelCycle {
	level: ThinkingLevel;
}

/** One user message a fork may branch at. */
export interface WireForkMessage {
	entryId: string;
	text: string;
}

/** Follow-up messages queued behind the current turn. */
export interface WireQueueSnapshot {
	steering: string[];
	followUp: string[];
}

/** A new, switched or cloned session, or the value false when the user cancelled the flow. */
export interface WireSessionOutcome {
	cancelled: boolean;
}

/** A forked session and the user text the fork brought back to the editor. */
export interface WireForkOutcome {
	text?: string;
	cancelled: boolean;
}

/** The entries a session has after a given entry, plus the current leaf. */
export interface WireEntriesPage {
	entries: WireSessionEntry[];
	leafId: string | null;
}

/** The session tree and its current leaf. */
export interface WireSessionTree {
	tree: WireSessionTreeNode[];
	leafId: string | null;
}

/** Where export_html wrote the file. */
export interface WireExportedHtml {
	path: string;
}

/** The last assistant text, or null when there is none. */
export interface WireLastAssistantText {
	text: string | null;
}

/** The model list get_available_models reports. */
export interface WireAvailableModels {
	models: readonly WireModel[];
}

/** The thinking levels get_available_thinking_levels reports. */
export interface WireAvailableThinkingLevels {
	levels: ThinkingLevel[];
}

/** The messages of a session. */
export interface WireMessages {
	messages: AgentMessage[];
}

/** The slash commands the session offers beyond the client's own. */
export interface WireCommands {
	commands: SlashCommand[];
}

/** Argument completions for one slash command; null means no suggestions. */
export interface WireArgumentCompletions {
	items: WireAutocompleteItem[] | null;
}

/** A prompt that started or was queued; the server answers when the preflight settles. */
export interface WirePromptOutcome {
	disposition: PromptDisposition;
}

/** A steer or follow-up that was queued or handled immediately. */
export interface WireQueuedInputOutcome {
	disposition: QueuedInputDisposition;
}

/** Response data by command type; undefined for commands that only acknowledge success. */
export interface CommandResultMap {
	prompt: WirePromptOutcome;
	steer: WireQueuedInputOutcome;
	follow_up: WireQueuedInputOutcome;
	abort: undefined;
	abort_branch_summary: undefined;
	clear_queue: WireQueueSnapshot;
	new_session: WireSessionOutcome;
	get_state: WireSessionRuntimeState;
	get_footer: FooterState;
	get_startup: StartupState;
	set_model: WireModel;
	cycle_model: WireModelCycle | null;
	get_available_models: WireAvailableModels;
	set_thinking_level: undefined;
	cycle_thinking_level: WireThinkingLevelCycle | null;
	get_available_thinking_levels: WireAvailableThinkingLevels;
	set_steering_mode: undefined;
	set_follow_up_mode: undefined;
	compact: WireCompactionResult;
	set_auto_compaction: undefined;
	set_auto_retry: undefined;
	abort_retry: undefined;
	bash: WireBashResult;
	abort_bash: undefined;
	get_session_stats: WireSessionStats;
	export_html: WireExportedHtml;
	switch_session: WireSessionOutcome;
	fork: WireForkOutcome;
	clone: WireSessionOutcome;
	get_fork_messages: { messages: WireForkMessage[] };
	get_entries: WireEntriesPage;
	get_tree: WireSessionTree;
	navigate_tree: WireTreeNavigationOutcome;
	set_label: undefined;
	get_last_assistant_text: WireLastAssistantText;
	set_session_name: undefined;
	get_sessions: { sessions: WireSessionInfo[] };
	delete_session: WireDeleteSessionResult;
	rename_session: undefined;
	import_session: WireSessionOutcome;
	get_settings: WireSettings;
	set_setting: WireSettings;
	get_themes: WireThemeState;
	set_theme: WireThemeState;
	get_scoped_models: WireScopedModelsState;
	set_scoped_models: WireScopedModelsState;
	get_trust: WireTrustState;
	set_trust: WireTrustState;
	get_login_providers: { providers: WireLoginProvider[] };
	get_logout_providers: { providers: WireLogoutProvider[] };
	login: WireAuthResult;
	logout: WireAuthResult;
	reload: undefined;
	get_changelog: { markdown: string };
	get_messages: WireMessages;
	get_commands: WireCommands;
	get_argument_completions: WireArgumentCompletions;
	get_bug_report_context: WireBugReportContext;
	summarize_bug_report: WireBugReportSummary;
	abort_bug_report: undefined;
	prepare_bug_report: WireBugReportPrepared;
	deliver_bug_report: WireBugReportDeliveryResult;
}

/** The data type one command type answers with. */
export type CommandResultOf<K extends CommandType> = CommandResultMap[K];

/** The command variant with one command type. */
export type CommandFor<K extends CommandType> = Extract<Command, { type: K }>;

/** Command types that answer with data. */
export type DataCommandType = {
	[K in CommandType]: CommandResultMap[K] extends undefined ? never : K;
}[CommandType];

/** Command types that only acknowledge success. */
export type NoDataCommandType = Exclude<CommandType, DataCommandType>;

/** A successful response with its command and data correlated. */
export type TypedResponse =
	| { [K in DataCommandType]: { command: K; success: true; data: CommandResultOf<K> } }[DataCommandType]
	| { [K in NoDataCommandType]: { command: K; success: true } }[NoDataCommandType];
