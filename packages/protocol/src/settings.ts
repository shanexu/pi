/**
 * The settings view and the setting changes a client may send. The server applies a change to the
 * session and its settings manager; the client only sends the selected value.
 */
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { WireModel } from "./model.ts";

export type WireSteeringMode = "all" | "one-at-a-time";
export type WireTransportSetting = "auto" | "sse" | "websocket" | "websocket-cached";
export type WireSessionShareDestination = "auto" | "gist" | "radius";
export type WireCacheWarmingMode = "off" | "streaming" | "idle";
export type WireDefaultProjectTrust = "ask" | "always" | "never";
export type WireQuietStartup = boolean | "header";
export type WireMermaidRenderingMode = "off" | "final" | "streaming";
export type WireDoubleEscapeAction = "fork" | "tree" | "none";
export type WireTreeFilterMode = "default" | "no-tools" | "user-only" | "labeled-only" | "all";
export type WireTuiMode = "regular" | "fullscreen";
export type WireFullscreenExitOutput = "transcript" | "resume-hint";
export type WireFullscreenScrollbar = "auto" | "always" | "hidden";
export type WireWheelScrollLines = number | "auto";
export type WireNoticeKey = "cacheMisses" | "cacheWarming" | "compactionCosts" | "reasoningDrops";

export interface WireWarningSettings {
	anthropicExtraUsage?: boolean;
}

export interface WireNoticeSettings {
	cacheMisses?: boolean;
	cacheWarming?: boolean;
	compactionCosts?: boolean;
	reasoningDrops?: boolean;
}

/** Cache-warming modes in selector cycle order. */
export const WIRE_CACHE_WARMING_MODES = ["off", "streaming", "idle"] as const satisfies readonly WireCacheWarmingMode[];

/** Defaults for the warnings object, matching the server settings defaults. */
export const DEFAULT_WARNING_SETTINGS: WireWarningSettings = { anthropicExtraUsage: true };

/** Defaults for the notices object, matching the server settings defaults. */
export const DEFAULT_NOTICE_SETTINGS: WireNoticeSettings = {
	cacheMisses: false,
	cacheWarming: false,
	compactionCosts: false,
	reasoningDrops: false,
};

/** The available themes and the selected theme setting. */
export interface WireThemeState {
	themes: string[];
	current: string;
}

/** Everything the settings selector and its submenus read, as plain wire data. */
export interface WireSettings {
	autoCompact: boolean;
	defaultModel: string;
	currentModel?: WireModel;
	availableDefaultModels: readonly WireModel[];
	showImages: boolean;
	imageWidthCells: number;
	autoResizeImages: boolean;
	blockImages: boolean;
	enableSkillCommands: boolean;
	steeringMode: WireSteeringMode;
	followUpMode: WireSteeringMode;
	transport: WireTransportSetting;
	sessionShareDestination: WireSessionShareDestination;
	httpIdleTimeoutMs: number;
	cacheWarmingMode: WireCacheWarmingMode;
	thinkingLevel: ThinkingLevel;
	availableThinkingLevels: ThinkingLevel[];
	modelThinkingLevels: Record<string, ThinkingLevel>;
	currentTheme: string;
	availableThemes: string[];
	hideThinkingBlock: boolean;
	mermaidRenderingMode: WireMermaidRenderingMode;
	collapseChangelog: boolean;
	doubleEscapeAction: WireDoubleEscapeAction;
	treeFilterMode: WireTreeFilterMode;
	branchSummarySkipPrompt: boolean;
	showHardwareCursor: boolean;
	editorPaddingX: number;
	outputPad: 0 | 1;
	autocompleteMaxVisible: number;
	quietStartup: WireQuietStartup;
	defaultProjectTrust: WireDefaultProjectTrust;
	clearOnShrink: boolean;
	showTerminalProgress: boolean;
	tuiMode: WireTuiMode;
	fullscreenExitOutput: WireFullscreenExitOutput;
	fullscreenScrollbar: WireFullscreenScrollbar;
	fullscreenCopyOnSelect: boolean;
	fullscreenWheelScrollLines: WireWheelScrollLines;
	warnings: WireWarningSettings;
	notices: WireNoticeSettings;
}

/** One settings change from the settings selector or one of its submenus. */
export type SettingChange =
	| { key: "auto_compact"; value: boolean }
	| { key: "show_images"; value: boolean }
	| { key: "image_width_cells"; value: number }
	| { key: "auto_resize_images"; value: boolean }
	| { key: "block_images"; value: boolean }
	| { key: "enable_skill_commands"; value: boolean }
	| { key: "steering_mode"; value: WireSteeringMode }
	| { key: "follow_up_mode"; value: WireSteeringMode }
	| { key: "transport"; value: WireTransportSetting }
	| { key: "session_share_destination"; value: WireSessionShareDestination }
	| { key: "http_idle_timeout_ms"; value: number }
	| { key: "cache_warming_mode"; value: WireCacheWarmingMode }
	| { key: "model_thinking_level"; provider: string; modelId: string; level: ThinkingLevel }
	| { key: "remove_model_thinking_level"; provider: string; modelId: string }
	| { key: "theme"; value: string }
	| { key: "hide_thinking_block"; value: boolean }
	| { key: "mermaid_rendering_mode"; value: WireMermaidRenderingMode }
	| { key: "collapse_changelog"; value: boolean }
	| { key: "double_escape_action"; value: WireDoubleEscapeAction }
	| { key: "tree_filter_mode"; value: WireTreeFilterMode }
	| { key: "show_hardware_cursor"; value: boolean }
	| { key: "editor_padding_x"; value: number }
	| { key: "output_pad"; value: 0 | 1 }
	| { key: "autocomplete_max_visible"; value: number }
	| { key: "quiet_startup"; value: WireQuietStartup }
	| { key: "default_project_trust"; value: WireDefaultProjectTrust }
	| { key: "clear_on_shrink"; value: boolean }
	| { key: "show_terminal_progress"; value: boolean }
	| { key: "tui_mode"; value: WireTuiMode }
	| { key: "fullscreen_exit_output"; value: WireFullscreenExitOutput }
	| { key: "fullscreen_scrollbar"; value: WireFullscreenScrollbar }
	| { key: "fullscreen_copy_on_select"; value: boolean }
	| { key: "fullscreen_wheel_scroll_lines"; value: WireWheelScrollLines }
	| { key: "warnings"; value: WireWarningSettings }
	| { key: "notice"; notice: WireNoticeKey; shown: boolean };
