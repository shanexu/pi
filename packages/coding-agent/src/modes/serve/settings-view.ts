/**
 * The settings view the client's settings selector reads and the mutations its changes make on the
 * server-owned session and settings manager.
 */
import type {
	SettingChange,
	WireModel,
	WireScopedModel,
	WireScopedModelsState,
	WireSettings,
	WireThemeState,
} from "@earendil-works/pi-protocol";
import { getAvailableThemes, SYSTEM_THEME_NAME } from "@earendil-works/pi-tui-client/theme";
import type { AgentSession } from "../../core/agent-session.ts";
import { DEFAULT_THINKING_LEVEL, THINKING_LEVEL_OPTIONS } from "../../core/defaults.ts";
import { configureHttpDispatcher } from "../../core/http-dispatcher.ts";
import { resolveModelScopeFromModels } from "../../core/model-resolver.ts";

/** Reads everything the settings selector shows from the live session and its settings. */
export function buildSettingsView(session: AgentSession): WireSettings {
	const settings = session.settingsManager;
	const defaultProvider = settings.getDefaultProvider();
	const defaultModelId = settings.getDefaultModel();
	const defaultModel = defaultProvider && defaultModelId ? `${defaultProvider}/${defaultModelId}` : "not set";
	return {
		autoCompact: session.autoCompactionEnabled,
		defaultModel,
		...(session.model !== undefined ? { currentModel: session.model } : {}),
		availableDefaultModels: [...session.modelRuntime.getAvailableSnapshot()],
		showImages: settings.getShowImages(),
		imageWidthCells: settings.getImageWidthCells(),
		autoResizeImages: settings.getImageAutoResize(),
		blockImages: settings.getBlockImages(),
		enableSkillCommands: settings.getEnableSkillCommands(),
		steeringMode: session.steeringMode,
		followUpMode: session.followUpMode,
		transport: settings.getTransport(),
		sessionShareDestination: settings.getSessionShareDestination(),
		httpIdleTimeoutMs: settings.getHttpIdleTimeoutMs(),
		cacheWarmingMode: settings.getCacheWarmingMode(),
		thinkingLevel: settings.getDefaultThinkingLevel() ?? DEFAULT_THINKING_LEVEL,
		availableThinkingLevels: [...THINKING_LEVEL_OPTIONS],
		modelThinkingLevels: settings.getAllModelThinkingLevels(),
		currentTheme: settings.getThemeSetting() ?? SYSTEM_THEME_NAME,
		availableThemes: getAvailableThemes(),
		hideThinkingBlock: settings.getHideThinkingBlock(),
		mermaidRenderingMode: settings.getMermaidRenderingMode(),
		collapseChangelog: settings.getCollapseChangelog(),
		doubleEscapeAction: settings.getDoubleEscapeAction(),
		treeFilterMode: settings.getTreeFilterMode(),
		branchSummarySkipPrompt: settings.getBranchSummarySkipPrompt(),
		showHardwareCursor: settings.getShowHardwareCursor(),
		editorPaddingX: settings.getEditorPaddingX(),
		outputPad: settings.getOutputPad(),
		autocompleteMaxVisible: settings.getAutocompleteMaxVisible(),
		quietStartup: settings.getQuietStartup(),
		defaultProjectTrust: settings.getDefaultProjectTrust(),
		clearOnShrink: settings.getClearOnShrink(),
		showTerminalProgress: settings.getShowTerminalProgress(),
		tuiMode: settings.getTuiMode(),
		fullscreenExitOutput: settings.getFullscreenExitOutput(),
		fullscreenScrollbar: settings.getFullscreenScrollbar(),
		fullscreenCopyOnSelect: settings.getFullscreenCopyOnSelect(),
		fullscreenWheelScrollLines: settings.getFullscreenWheelScrollLines(),
		warnings: settings.getWarnings(),
		notices: settings.getNotices(),
	};
}

/** Applies one setting change to the session and its settings manager, then returns the new view. */
export function applySettingChange(session: AgentSession, change: SettingChange): WireSettings {
	const settings = session.settingsManager;
	switch (change.key) {
		case "auto_compact":
			session.setAutoCompactionEnabled(change.value);
			break;
		case "show_images":
			settings.setShowImages(change.value);
			break;
		case "image_width_cells":
			settings.setImageWidthCells(change.value);
			break;
		case "auto_resize_images":
			settings.setImageAutoResize(change.value);
			break;
		case "block_images":
			settings.setBlockImages(change.value);
			break;
		case "enable_skill_commands":
			settings.setEnableSkillCommands(change.value);
			break;
		case "steering_mode":
			session.setSteeringMode(change.value);
			break;
		case "follow_up_mode":
			session.setFollowUpMode(change.value);
			break;
		case "transport":
			settings.setTransport(change.value);
			session.agent.transport = change.value;
			break;
		case "session_share_destination":
			settings.setSessionShareDestination(change.value);
			break;
		case "http_idle_timeout_ms":
			settings.setHttpIdleTimeoutMs(change.value);
			configureHttpDispatcher(change.value);
			break;
		case "cache_warming_mode":
			session.setCacheWarmingMode(change.value);
			break;
		case "model_thinking_level":
			settings.setModelThinkingLevel(change.provider, change.modelId, change.level);
			applyThinkingLevelIfCurrentModel(session, change.provider, change.modelId, change.level);
			break;
		case "remove_model_thinking_level":
			settings.removeModelThinkingLevel(change.provider, change.modelId);
			applyThinkingLevelIfCurrentModel(
				session,
				change.provider,
				change.modelId,
				settings.getDefaultThinkingLevel() ?? DEFAULT_THINKING_LEVEL,
			);
			break;
		case "theme":
			settings.setTheme(change.value);
			break;
		case "hide_thinking_block":
			settings.setHideThinkingBlock(change.value);
			break;
		case "mermaid_rendering_mode":
			settings.setMermaidRenderingMode(change.value);
			break;
		case "collapse_changelog":
			settings.setCollapseChangelog(change.value);
			break;
		case "double_escape_action":
			settings.setDoubleEscapeAction(change.value);
			break;
		case "tree_filter_mode":
			settings.setTreeFilterMode(change.value);
			break;
		case "show_hardware_cursor":
			settings.setShowHardwareCursor(change.value);
			break;
		case "editor_padding_x":
			settings.setEditorPaddingX(change.value);
			break;
		case "output_pad":
			settings.setOutputPad(change.value);
			break;
		case "autocomplete_max_visible":
			settings.setAutocompleteMaxVisible(change.value);
			break;
		case "quiet_startup":
			settings.setQuietStartup(change.value);
			break;
		case "default_project_trust":
			settings.setDefaultProjectTrust(change.value);
			break;
		case "clear_on_shrink":
			settings.setClearOnShrink(change.value);
			break;
		case "show_terminal_progress":
			settings.setShowTerminalProgress(change.value);
			break;
		case "tui_mode":
			settings.setTuiMode(change.value);
			break;
		case "fullscreen_exit_output":
			settings.setFullscreenExitOutput(change.value);
			break;
		case "fullscreen_scrollbar":
			settings.setFullscreenScrollbar(change.value);
			break;
		case "fullscreen_copy_on_select":
			settings.setFullscreenCopyOnSelect(change.value);
			break;
		case "fullscreen_wheel_scroll_lines":
			settings.setFullscreenWheelScrollLines(change.value);
			break;
		case "warnings":
			settings.setWarnings(change.value);
			break;
		case "notice":
			settings.setNotice(change.notice, change.shown);
			break;
	}
	return buildSettingsView(session);
}

function applyThinkingLevelIfCurrentModel(
	session: AgentSession,
	provider: string,
	modelId: string,
	level: Parameters<AgentSession["setThinkingLevel"]>[0],
): void {
	const current = session.model;
	if (current && current.provider === provider && current.id === modelId) {
		session.setThinkingLevel(level);
	}
}

/** The theme names the theme selector lists and the persisted selection. */
export function buildThemeState(session: AgentSession): WireThemeState {
	return {
		themes: getAvailableThemes(),
		current: session.settingsManager.getThemeSetting() ?? SYSTEM_THEME_NAME,
	};
}

/** Applies a theme selection to the persisted settings and returns the new theme state. */
export function applyThemeChange(session: AgentSession, theme: string): WireThemeState {
	session.settingsManager.setTheme(theme);
	return buildThemeState(session);
}

/** What the scoped models selector shows and the models the session currently cycles through. */
export function buildScopedModelsState(session: AgentSession): WireScopedModelsState {
	const availableModels = [...session.modelRuntime.getAvailableSnapshot()];
	const patterns = session.settingsManager.getEnabledModels();
	const sessionScopedModels: WireScopedModel[] = session.scopedModels.map((scoped) => {
		const model: WireScopedModel = { model: scoped.model };
		if (scoped.thinkingLevel !== undefined) model.thinkingLevel = scoped.thinkingLevel;
		return model;
	});
	const enabledModelIds = enabledModelIdsOf(patterns, availableModels, sessionScopedModels);
	return { availableModels, enabledModelIds, sessionScopedModels };
}

/** Sets the session's scoped models and optionally persists the enabled model patterns. */
export function applyScopedModelsChange(
	session: AgentSession,
	selectedModelIds: string[] | null,
	persist: boolean,
): WireScopedModelsState {
	const availableModels = [...session.modelRuntime.getAvailableSnapshot()];
	const availableIds = new Set(availableModels.map(modelKey));
	const enabledIds = selectedModelIds === null ? null : [...selectedModelIds];
	const hasEnabledAvailable = enabledIds?.some((id) => availableIds.has(id)) ?? false;
	const allAvailableEnabled = enabledIds !== null && [...availableIds].every((id) => enabledIds.includes(id));
	if (enabledIds && hasEnabledAvailable && !allAvailableEnabled) {
		const resolved = resolveModelScopeFromModels(enabledIds, availableModels);
		session.setScopedModels(resolved.scopedModels.map((scoped) => ({ ...scoped })));
	} else {
		session.setScopedModels([]);
	}
	if (persist) {
		const allModelsEnabled =
			enabledIds !== null &&
			availableIds.size === enabledIds.length &&
			enabledIds.every((id) => availableIds.has(id));
		session.settingsManager.setEnabledModels(enabledIds === null || allModelsEnabled ? undefined : enabledIds);
	}
	return buildScopedModelsState(session);
}

function enabledModelIdsOf(
	patterns: string[] | undefined,
	availableModels: WireModel[],
	sessionScopedModels: WireScopedModel[],
): string[] | null {
	if (sessionScopedModels.length > 0) return sessionScopedModels.map((scoped) => modelKey(scoped.model));
	if (!patterns || patterns.length === 0) return null;
	const resolved = resolveModelScopeFromModels(patterns, availableModels);
	const enabled = resolved.scopedModels.map((scoped) => modelKey(scoped.model));
	for (const diagnostic of resolved.diagnostics) {
		if (diagnostic.code === "no-match" && !enabled.includes(diagnostic.pattern)) enabled.push(diagnostic.pattern);
	}
	return enabled;
}

function modelKey(model: WireModel): string {
	return `${model.provider}/${model.id}`;
}
