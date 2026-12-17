/**
 * The settings overlay reads the session settings through the protocol, sends accepted changes as
 * `set_setting` commands, and reports their client-visible effects to the attach loop.
 */
import type { Command, SettingChange, WireSettings } from "@earendil-works/pi-protocol";
import { TuiMainScreen } from "@earendil-works/pi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import type { CommandHost } from "../src/commands/host.ts";
import { openSettingsSelector, type SettingsSelectorContext } from "../src/settings-selectors.ts";
import { initTheme } from "../src/theme/theme.ts";

function settings(overrides: Partial<WireSettings> = {}): WireSettings {
	return {
		autoCompact: true,
		defaultModel: "",
		availableDefaultModels: [],
		showImages: true,
		imageWidthCells: 60,
		autoResizeImages: true,
		blockImages: false,
		enableSkillCommands: true,
		steeringMode: "one-at-a-time",
		followUpMode: "one-at-a-time",
		transport: "auto",
		sessionShareDestination: "auto",
		httpIdleTimeoutMs: 300_000,
		cacheWarmingMode: "off",
		thinkingLevel: "high",
		availableThinkingLevels: ["off", "high"],
		modelThinkingLevels: {},
		currentTheme: "dark",
		availableThemes: ["system", "dark", "light"],
		hideThinkingBlock: false,
		mermaidRenderingMode: "off",
		collapseChangelog: false,
		doubleEscapeAction: "fork",
		treeFilterMode: "default",
		branchSummarySkipPrompt: false,
		showHardwareCursor: false,
		editorPaddingX: 0,
		outputPad: 0,
		autocompleteMaxVisible: 5,
		quietStartup: false,
		defaultProjectTrust: "never",
		clearOnShrink: false,
		showTerminalProgress: false,
		tuiMode: "regular",
		fullscreenExitOutput: "transcript",
		fullscreenScrollbar: "auto",
		fullscreenCopyOnSelect: false,
		fullscreenWheelScrollLines: "auto",
		warnings: {},
		notices: {},
		...overrides,
	};
}

interface FakeSettingsContext extends SettingsSelectorContext {
	calls: Command[];
	noted: string[];
	localChanges: SettingChange[];
}

function fakeSettingsContext(current: WireSettings, failures: Set<string> = new Set()): FakeSettingsContext {
	const calls: Command[] = [];
	const noted: string[] = [];
	const localChanges: SettingChange[] = [];
	const call = (async (command: Command) => {
		calls.push(command);
		if (failures.has(command.type)) {
			throw new Error("the session said no");
		}
		if (command.type === "get_settings") return current;
		if (command.type === "set_setting") {
			const change = command.change;
			switch (change.key) {
				case "auto_compact":
					current = { ...current, autoCompact: change.value };
					break;
				case "theme":
					current = { ...current, currentTheme: change.value };
					break;
			}
			return current;
		}
		throw new Error(`unexpected command ${command.type}`);
	}) as CommandHost["call"];
	return {
		calls,
		noted,
		localChanges,
		call,
		note: (text) => noted.push(text),
		applyLocalSetting: (change) => localChanges.push(change),
	};
}

function testTui(): { tui: TuiMainScreen; terminal: VirtualTerminal } {
	const terminal = new VirtualTerminal(100, 30);
	const tui = new TuiMainScreen(terminal, false);
	tui.start();
	return { tui, terminal };
}

async function waitFor(tui: TuiMainScreen, condition: () => boolean, timeoutMs = 2000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) {
			throw new Error("the settings selector did not render");
		}
		tui.renderNow();
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

describe("settings selector overlay", () => {
	beforeEach(() => initTheme(undefined, false));

	it("persists a changed value through set_setting and applies its local effect", async () => {
		const { tui, terminal } = testTui();
		const ctx = fakeSettingsContext(settings());
		const answer = openSettingsSelector(tui, ctx);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("Auto-compact"));
		terminal.sendInput("\r");
		await waitFor(tui, () => ctx.calls.some((command) => command.type === "set_setting"));
		await waitFor(tui, () => ctx.localChanges.length === 1);
		expect(ctx.calls.find((command) => command.type === "set_setting")).toEqual({
			type: "set_setting",
			change: { key: "auto_compact", value: false },
		});
		expect(ctx.localChanges).toEqual([{ key: "auto_compact", value: false }]);
		terminal.sendInput("\x1b");
		await expect(answer).resolves.toBeUndefined();
		tui.stop();
	});

	it("reports a rejected change and keeps the local setting unchanged", async () => {
		const { tui, terminal } = testTui();
		const ctx = fakeSettingsContext(settings(), new Set(["set_setting"]));
		const answer = openSettingsSelector(tui, ctx);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("Auto-compact"));
		terminal.sendInput("\r");
		await waitFor(tui, () => ctx.noted.length === 1);
		expect(ctx.noted).toEqual(["Error: the session said no"]);
		expect(ctx.localChanges).toEqual([]);
		terminal.sendInput("\x1b");
		await expect(answer).resolves.toBeUndefined();
		tui.stop();
	});
});
