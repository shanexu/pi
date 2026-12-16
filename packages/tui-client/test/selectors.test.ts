/**
 * The selector overlays read their data from protocol commands and send the chosen change back through them.
 */

import type { Api, Model } from "@earendil-works/pi-ai";
import type { Command } from "@earendil-works/pi-protocol";
import { TuiMainScreen } from "@earendil-works/pi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import type { CommandHost } from "../src/commands/host.ts";
import {
	openModelSelector,
	openScopedModelsSelector,
	openThemeSelector,
	openThinkingSelector,
} from "../src/selectors.ts";
import { initTheme } from "../src/theme/theme.ts";

function testModel(provider: string, id: string, name: string): Model<Api> {
	return {
		id,
		name,
		provider,
		api: "openai-completions",
		baseUrl: "http://localhost",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1000,
		maxTokens: 100,
	};
}

interface FakeSelectorHost {
	ctx: Parameters<typeof openModelSelector>[1];
	calls: Command[];
	noted: string[];
}

/** Answers the commands the selectors issue from the given answers, recording every command sent. */
function fakeSelectorHost(answers: Record<string, unknown>): FakeSelectorHost {
	const calls: Command[] = [];
	const noted: string[] = [];
	const call = (async (command: Command) => {
		calls.push(command);
		if (!(command.type in answers)) {
			throw new Error(`unexpected command ${command.type}`);
		}
		return answers[command.type];
	}) as CommandHost["call"];
	return { ctx: { call, note: (text) => noted.push(text) }, calls, noted };
}

const BASE_STATE = {
	thinkingLevel: "high",
	isStreaming: false,
	isCompacting: false,
	steeringMode: "one-at-a-time",
	followUpMode: "one-at-a-time",
	sessionId: "s1",
	autoCompactionEnabled: true,
	messageCount: 0,
	pendingMessageCount: 0,
} as const;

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
			throw new Error("the selector did not render");
		}
		tui.renderNow();
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

describe("selector overlays", () => {
	beforeEach(() => initTheme(undefined, false));

	it("selects a model from the available list and switches through set_model", async () => {
		const { tui, terminal } = testTui();
		const host = fakeSelectorHost({
			get_available_models: { models: [testModel("p", "a", "Alpha"), testModel("p", "b", "Beta")] },
			get_state: BASE_STATE,
			get_scoped_models: { availableModels: [], enabledModelIds: null, sessionScopedModels: [] },
			set_model: testModel("p", "a", "Alpha"),
		});
		const answer = openModelSelector(tui, host.ctx);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("Beta"));
		terminal.sendInput("\r");
		await expect(answer).resolves.toBe("Model: a");
		expect(host.calls.at(-1)).toEqual({ type: "set_model", provider: "p", modelId: "a" });
		tui.stop();
	});

	it("closes the thinking selector on cancel without changing the level", async () => {
		const { tui, terminal } = testTui();
		const host = fakeSelectorHost({
			get_available_thinking_levels: { levels: ["off", "high"] },
			get_state: BASE_STATE,
		});
		const answer = openThinkingSelector(tui, host.ctx);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("high"));
		terminal.sendInput("\x1b");
		await expect(answer).resolves.toBeUndefined();
		expect(host.calls.map((command) => command.type)).not.toContain("set_thinking_level");
		tui.stop();
	});

	it("confirms the selected theme and persists it through set_theme", async () => {
		const { tui, terminal } = testTui();
		const host = fakeSelectorHost({
			get_themes: { themes: ["system", "dark", "light"], current: "dark" },
			set_theme: { themes: ["system", "dark", "light"], current: "dark" },
		});
		const answer = openThemeSelector(tui, host.ctx);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("light"));
		terminal.sendInput("\r");
		await expect(answer).resolves.toBe("Theme: dark");
		expect(host.calls.at(-1)).toEqual({ type: "set_theme", theme: "dark" });
		tui.stop();
	});

	it("loads the scoped models selector and resolves when cancelled", async () => {
		const { tui, terminal } = testTui();
		const host = fakeSelectorHost({
			get_scoped_models: {
				availableModels: [testModel("p", "a", "Alpha")],
				enabledModelIds: null,
				sessionScopedModels: [],
			},
		});
		const answer = openScopedModelsSelector(tui, host.ctx);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("Alpha"));
		terminal.sendInput("\x1b");
		await expect(answer).resolves.toBeUndefined();
		tui.stop();
	});
});
