/**
 * Settings selector overlay for the attached client: reads the session's settings through the protocol,
 * sends each change to the server, and reports local UI effects back to the attach loop.
 */

import type { SettingChange, WireNoticeKey } from "@earendil-works/pi-protocol";
import type { OverlayHandle, TUI } from "@earendil-works/pi-tui";
import {
	type SettingsCallbacks,
	type SettingsConfig,
	SettingsSelectorComponent,
} from "./components/settings-selector.ts";
import type { SelectorContext } from "./selectors.ts";
import { SELECTOR_OVERLAY } from "./selectors.ts";
import { getTerminalTheme, resolveThemeSetting, SYSTEM_THEME_NAME, setTheme } from "./theme/theme.ts";

export interface SettingsSelectorContext extends SelectorContext {
	/** Applies the client-visible side effect of a setting change after the server accepts it. */
	applyLocalSetting(change: SettingChange): void;
}

/** Opens the settings selector; saving a change persists it through `set_setting`. */
export async function openSettingsSelector(tui: TUI, ctx: SettingsSelectorContext): Promise<string | undefined> {
	const settings = await ctx.call({ type: "get_settings" });
	const config: SettingsConfig = { ...settings, terminalTheme: getTerminalTheme() };
	const previousTheme = resolveThemeSetting(settings.currentTheme, getTerminalTheme()) ?? SYSTEM_THEME_NAME;
	let previewed = previousTheme;

	const restorePreview = (): void => {
		if (ctx.restoreTheme) {
			ctx.restoreTheme();
			previewed = previousTheme;
			tui.requestRender();
			return;
		}
		if (previewed === previousTheme) return;
		setTheme(previousTheme, false);
		previewed = previousTheme;
		tui.requestRender();
	};

	let close: () => void = () => {};

	const send = (change: SettingChange): void => {
		void ctx
			.call({ type: "set_setting", change })
			.then(() => {
				ctx.applyLocalSetting(change);
			})
			.catch((error: unknown) => {
				if (change.key === "theme") restorePreview();
				ctx.note(`Error: ${error instanceof Error ? error.message : String(error)}`);
			});
	};

	const callbacks: SettingsCallbacks = {
		onAutoCompactChange: (value) => send({ key: "auto_compact", value }),
		onShowImagesChange: (value) => send({ key: "show_images", value }),
		onImageWidthCellsChange: (value) => send({ key: "image_width_cells", value }),
		onAutoResizeImagesChange: (value) => send({ key: "auto_resize_images", value }),
		onBlockImagesChange: (value) => send({ key: "block_images", value }),
		onEnableSkillCommandsChange: (value) => send({ key: "enable_skill_commands", value }),
		onSteeringModeChange: (value) => send({ key: "steering_mode", value }),
		onFollowUpModeChange: (value) => send({ key: "follow_up_mode", value }),
		onTransportChange: (value) => send({ key: "transport", value }),
		onSessionShareDestinationChange: (value) => send({ key: "session_share_destination", value }),
		onHttpIdleTimeoutMsChange: (value) => send({ key: "http_idle_timeout_ms", value }),
		onCacheWarmingModeChange: (value) => send({ key: "cache_warming_mode", value }),
		onModelThinkingLevelChange: (provider, modelId, level) =>
			send({ key: "model_thinking_level", provider, modelId, level }),
		onModelThinkingLevelRemove: (provider, modelId) =>
			send({ key: "remove_model_thinking_level", provider, modelId }),
		onThemeChange: (value) => send({ key: "theme", value }),
		onThemePreview: (value) => {
			if (ctx.previewTheme) {
				ctx.previewTheme(value);
				const resolved = resolveThemeSetting(value, getTerminalTheme()) ?? previousTheme;
				previewed = resolved;
			} else {
				const resolved = resolveThemeSetting(value, getTerminalTheme()) ?? previousTheme;
				if (setTheme(resolved, false).success) previewed = resolved;
			}
			tui.requestRender();
		},
		onHideThinkingBlockChange: (value) => send({ key: "hide_thinking_block", value }),
		onMermaidRenderingModeChange: (value) => send({ key: "mermaid_rendering_mode", value }),
		onCollapseChangelogChange: (value) => send({ key: "collapse_changelog", value }),
		onDoubleEscapeActionChange: (value) => send({ key: "double_escape_action", value }),
		onTreeFilterModeChange: (value) => send({ key: "tree_filter_mode", value }),
		onShowHardwareCursorChange: (value) => send({ key: "show_hardware_cursor", value }),
		onEditorPaddingXChange: (value) => send({ key: "editor_padding_x", value }),
		onOutputPadChange: (value) => send({ key: "output_pad", value }),
		onAutocompleteMaxVisibleChange: (value) => send({ key: "autocomplete_max_visible", value }),
		onQuietStartupChange: (value) => send({ key: "quiet_startup", value }),
		onDefaultProjectTrustChange: (value) => send({ key: "default_project_trust", value }),
		onClearOnShrinkChange: (value) => send({ key: "clear_on_shrink", value }),
		onShowTerminalProgressChange: (value) => send({ key: "show_terminal_progress", value }),
		onTuiModeChange: (value) => send({ key: "tui_mode", value }),
		onFullscreenExitOutputChange: (value) => send({ key: "fullscreen_exit_output", value }),
		onFullscreenScrollbarChange: (value) => send({ key: "fullscreen_scrollbar", value }),
		onFullscreenCopyOnSelectChange: (value) => send({ key: "fullscreen_copy_on_select", value }),
		onFullscreenWheelScrollLinesChange: (value) => send({ key: "fullscreen_wheel_scroll_lines", value }),
		onWarningsChange: (value) => send({ key: "warnings", value }),
		onNoticeChange: (notice, shown) => send({ key: "notice", notice: notice as WireNoticeKey, shown }),
		onCancel: () => {
			restorePreview();
			close();
		},
	};

	return new Promise<string | undefined>((resolve) => {
		let handle: OverlayHandle | undefined;
		let finished = false;
		close = (): void => {
			if (finished) return;
			finished = true;
			handle?.hide();
			resolve(undefined);
		};
		const selector = new SettingsSelectorComponent(config, callbacks);
		handle = tui.showOverlay(selector, SELECTOR_OVERLAY);
		tui.requestRender();
	});
}
