/**
 * Selector overlays the attached client opens for the model, thinking level, scoped models and themes; each
 * reads and changes the session through protocol commands and closes when the user picks or cancels.
 */
import type { Api, Model } from "@earendil-works/pi-ai";
import type { OverlayHandle, TUI } from "@earendil-works/pi-tui";
import type { CommandHost } from "./commands/host.ts";
import { ModelSelectorComponent, type ModelSelectorRuntime } from "./components/model-selector.ts";
import { ScopedModelsSelectorComponent } from "./components/scoped-models-selector.ts";
import { ThemeSelectorComponent } from "./components/theme-selector.ts";
import { ThinkingSelectorComponent } from "./components/thinking-selector.ts";
import { getTerminalTheme, resolveThemeSetting, SYSTEM_THEME_NAME, setTheme } from "./theme/theme.ts";

export const SELECTOR_OVERLAY = { anchor: "center", width: "90%", maxHeight: "80%" } as const;

/** How the selector overlays report side effects such as saving the scoped model selection. */
export interface SelectorContext {
	call: CommandHost["call"];
	note(text: string): void;
	/** Previews a theme setting or name without changing the persisted setting. */
	previewTheme?(themeSettingOrName: string): void;
	/** Applies a theme setting already persisted by the session. */
	applyTheme?(themeSetting: string): void;
	/** Restores the current theme setting after a cancelled preview. */
	restoreTheme?(): void;
}

function findModel(models: readonly Model<Api>[], provider: string, id: string): Model<Api> | undefined {
	return models.find((model) => model.provider === provider && model.id === id);
}

/** Opens the model selector; choosing a model switches the session and resolves with the status line. */
export async function openModelSelector(
	tui: TUI,
	ctx: SelectorContext,
	initialSearch?: string,
): Promise<string | undefined> {
	const [available, state, scoped] = await Promise.all([
		ctx.call({ type: "get_available_models" }),
		ctx.call({ type: "get_state" }),
		ctx.call({ type: "get_scoped_models" }),
	]);
	const models = available.models;
	const currentModel = state.model === undefined ? undefined : findModel(models, state.model.provider, state.model.id);
	const runtime: ModelSelectorRuntime = {
		getAvailableSnapshot: () => models,
		getModel: (provider, id) => findModel(models, provider, id),
		getError: () => undefined,
	};
	return new Promise((resolve) => {
		let handle: OverlayHandle | undefined;
		let finished = false;
		const close = (text?: string): void => {
			if (finished) return;
			finished = true;
			selector.dispose();
			handle?.hide();
			resolve(text);
		};
		const selector = new ModelSelectorComponent(
			tui,
			currentModel,
			runtime,
			scoped.sessionScopedModels,
			(model) => {
				void ctx
					.call({ type: "set_model", provider: model.provider, modelId: model.id })
					.then(() => close(`Model: ${model.id}`))
					.catch((error: unknown) => close(`Error: ${error instanceof Error ? error.message : String(error)}`));
			},
			() => close(),
			initialSearch,
		);
		handle = tui.showOverlay(selector, SELECTOR_OVERLAY);
		tui.requestRender();
	});
}

/** Opens the thinking level selector; choosing a level changes it and resolves with the status line. */
export async function openThinkingSelector(tui: TUI, ctx: SelectorContext): Promise<string | undefined> {
	const [levels, state] = await Promise.all([
		ctx.call({ type: "get_available_thinking_levels" }),
		ctx.call({ type: "get_state" }),
	]);
	return new Promise((resolve) => {
		let handle: OverlayHandle | undefined;
		let finished = false;
		const close = (text?: string): void => {
			if (finished) return;
			finished = true;
			handle?.hide();
			resolve(text);
		};
		const selector = new ThinkingSelectorComponent(
			state.thinkingLevel,
			levels.levels,
			(level) => {
				void ctx
					.call({ type: "set_thinking_level", level })
					.then(() => close(`Thinking level: ${level}`))
					.catch((error: unknown) => close(`Error: ${error instanceof Error ? error.message : String(error)}`));
			},
			() => close(),
		);
		handle = tui.showOverlay(selector, SELECTOR_OVERLAY);
		tui.requestRender();
	});
}

/** Opens the scoped models selector; every toggle updates the session and Ctrl+S persists the list. */
export async function openScopedModelsSelector(tui: TUI, ctx: SelectorContext): Promise<string | undefined> {
	const initial = await ctx.call({ type: "get_scoped_models" });
	return new Promise((resolve) => {
		let handle: OverlayHandle | undefined;
		let finished = false;
		const close = (text?: string): void => {
			if (finished) return;
			finished = true;
			handle?.hide();
			resolve(text);
		};
		const selector = new ScopedModelsSelectorComponent(
			{ allModels: [...initial.availableModels], enabledModelIds: initial.enabledModelIds },
			{
				onChange: async (enabledModelIds) => {
					try {
						await ctx.call({ type: "set_scoped_models", enabledModelIds, persist: false });
					} catch (error) {
						ctx.note(`Error: ${error instanceof Error ? error.message : String(error)}`);
					}
				},
				onPersist: async (enabledModelIds) => {
					try {
						await ctx.call({ type: "set_scoped_models", enabledModelIds, persist: true });
						ctx.note("Model selection saved to settings");
					} catch (error) {
						ctx.note(`Error: ${error instanceof Error ? error.message : String(error)}`);
					}
				},
				onCancel: () => close(),
			},
		);
		handle = tui.showOverlay(selector, SELECTOR_OVERLAY);
		tui.requestRender();
	});
}

/** Opens the theme selector; moving through the list previews, confirming persists the theme. */
export async function openThemeSelector(tui: TUI, ctx: SelectorContext): Promise<string | undefined> {
	const themeState = await ctx.call({ type: "get_themes" });
	const previousTheme = resolveThemeSetting(themeState.current, getTerminalTheme()) ?? SYSTEM_THEME_NAME;
	let previewed = previousTheme;
	const applyPreview = (name: string): boolean => {
		if (ctx.previewTheme) {
			ctx.previewTheme(name);
			previewed = name;
			return true;
		}
		const result = setTheme(name, false);
		if (result.success) previewed = name;
		return result.success;
	};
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
	return new Promise((resolve) => {
		let handle: OverlayHandle | undefined;
		let finished = false;
		const close = (text?: string): void => {
			if (finished) return;
			finished = true;
			handle?.hide();
			resolve(text);
		};
		const selector = new ThemeSelectorComponent(
			previousTheme,
			(themeName) => {
				void ctx
					.call({ type: "set_theme", theme: themeName })
					.then(() => {
						if (ctx.applyTheme) ctx.applyTheme(themeName);
						previewed = themeName;
						close(`Theme: ${themeName}`);
					})
					.catch((error: unknown) => {
						restorePreview();
						close(`Error: ${error instanceof Error ? error.message : String(error)}`);
					});
			},
			() => {
				restorePreview();
				close();
			},
			(themeName) => {
				applyPreview(themeName);
				tui.requestRender();
			},
			themeState.themes,
		);
		handle = tui.showOverlay(selector, SELECTOR_OVERLAY);
		tui.requestRender();
	});
}
