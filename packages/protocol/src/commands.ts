/**
 * Commands a client may send to a session server. Payload types are the wire's own: an image, a thinking
 * level, and plain strings, so this file never needs the server's internals.
 */
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { WireAuthType } from "./auth.ts";
import type { SettingChange } from "./settings.ts";
import type { WireTrustUpdate } from "./trust.ts";

export type Command =
	// Prompting
	| { id?: string; type: "prompt"; message: string; images?: ImageContent[]; streamingBehavior?: "steer" | "followUp" }
	| { id?: string; type: "steer"; message: string; images?: ImageContent[] }
	| { id?: string; type: "follow_up"; message: string; images?: ImageContent[] }
	| { id?: string; type: "abort" }
	| { id?: string; type: "abort_branch_summary" }
	| { id?: string; type: "clear_queue" }
	| { id?: string; type: "new_session"; parentSession?: string }
	// State
	| { id?: string; type: "get_state" }
	| { id?: string; type: "get_footer" }
	| { id?: string; type: "get_startup" }
	// Model
	| { id?: string; type: "set_model"; provider: string; modelId: string }
	| { id?: string; type: "cycle_model"; direction?: "forward" | "backward" }
	| { id?: string; type: "get_available_models" }
	// Thinking
	| { id?: string; type: "set_thinking_level"; level: ThinkingLevel }
	| { id?: string; type: "cycle_thinking_level" }
	| { id?: string; type: "get_available_thinking_levels" }
	// Queue modes
	| { id?: string; type: "set_steering_mode"; mode: "all" | "one-at-a-time" }
	| { id?: string; type: "set_follow_up_mode"; mode: "all" | "one-at-a-time" }
	// Compaction
	| { id?: string; type: "compact"; customInstructions?: string }
	| { id?: string; type: "set_auto_compaction"; enabled: boolean }
	// Retry
	| { id?: string; type: "set_auto_retry"; enabled: boolean }
	| { id?: string; type: "abort_retry" }
	// Bash
	| { id?: string; type: "bash"; command: string; excludeFromContext?: boolean }
	| { id?: string; type: "abort_bash" }
	// Session
	| { id?: string; type: "get_session_stats" }
	| { id?: string; type: "export_html"; outputPath?: string }
	| { id?: string; type: "switch_session"; sessionPath: string }
	| { id?: string; type: "fork"; entryId: string }
	| { id?: string; type: "clone" }
	| { id?: string; type: "get_fork_messages" }
	| { id?: string; type: "get_entries"; since?: string }
	| { id?: string; type: "get_tree" }
	| { id?: string; type: "navigate_tree"; entryId: string; summarize?: boolean; customInstructions?: string }
	| { id?: string; type: "set_label"; entryId: string; label?: string }
	| { id?: string; type: "get_last_assistant_text" }
	| { id?: string; type: "set_session_name"; name: string }
	// Session list
	| { id?: string; type: "get_sessions"; scope?: "current" | "all" }
	| { id?: string; type: "delete_session"; sessionPath: string }
	| { id?: string; type: "rename_session"; sessionPath: string; name: string }
	| { id?: string; type: "import_session"; path: string; cwdOverride?: string }
	// Settings
	| { id?: string; type: "get_settings" }
	| { id?: string; type: "set_setting"; change: SettingChange }
	// Themes
	| { id?: string; type: "get_themes" }
	| { id?: string; type: "set_theme"; theme: string }
	// Scoped models
	| { id?: string; type: "get_scoped_models" }
	| { id?: string; type: "set_scoped_models"; enabledModelIds: string[] | null; persist?: boolean }
	// Project trust
	| { id?: string; type: "get_trust" }
	| { id?: string; type: "set_trust"; updates: WireTrustUpdate[] }
	// Authentication
	| { id?: string; type: "get_login_providers" }
	| { id?: string; type: "get_logout_providers" }
	| {
			id?: string;
			type: "login";
			/** Correlates auth_event, auth_prompt and auth_notice records with this login. */
			loginId: string;
			providerId: string;
			authType: WireAuthType;
	  }
	| { id?: string; type: "logout"; providerId: string; authType: WireAuthType }
	// Runtime
	| { id?: string; type: "reload" }
	| { id?: string; type: "get_changelog" }
	// Messages
	| { id?: string; type: "get_messages" }
	// Commands available for invocation via prompt
	| { id?: string; type: "get_commands" }
	| { id?: string; type: "get_argument_completions"; command: string; argumentPrefix: string }
	// Bug report
	| { id?: string; type: "get_bug_report_context" }
	| { id?: string; type: "summarize_bug_report"; abortId: string; hint?: string }
	| { id?: string; type: "abort_bug_report"; abortId: string }
	| {
			id?: string;
			type: "prepare_bug_report";
			hint?: string;
			includeSession: boolean;
			includeSummary: boolean;
			summary?: string;
	  }
	| { id?: string; type: "deliver_bug_report"; reportId: string; delivery: "upload" | "zip" };

export type CommandType = Command["type"];
