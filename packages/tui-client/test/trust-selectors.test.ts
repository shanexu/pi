/**
 * The trust overlay reads the server's trust state and saves the selected decision through set_trust.
 */

import type { WireTrustState } from "@earendil-works/pi-protocol";
import { setKeybindings, TuiMainScreen } from "@earendil-works/pi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import type { CommandHost } from "../src/commands/host.ts";
import { KeybindingsManager } from "../src/keybindings-manager.ts";
import { initTheme } from "../src/theme/theme.ts";
import { openTrustSelector } from "../src/trust-selectors.ts";

const TRUST_STATE: WireTrustState = {
	cwd: "/project",
	savedDecision: null,
	projectTrusted: false,
	options: [
		{
			label: "Trust",
			trusted: true,
			updates: [{ path: "/project", decision: true }],
			savedPath: "/project",
		},
		{
			label: "Do not trust",
			trusted: false,
			updates: [{ path: "/project", decision: false }],
			savedPath: "/project",
		},
	],
};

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

describe("trust selector overlay", () => {
	beforeEach(() => {
		setKeybindings(new KeybindingsManager());
		initTheme(undefined, false);
	});

	it("loads the trust state and saves the selected decision through set_trust", async () => {
		const { tui, terminal } = testTui();
		const calls: Array<{ type: string }> = [];
		const call = (async (command: { type: string }) => {
			calls.push(command);
			if (command.type === "get_trust") return TRUST_STATE;
			if (command.type === "set_trust") return TRUST_STATE;
			throw new Error(`unexpected command ${command.type}`);
		}) as CommandHost["call"];
		const answer = openTrustSelector(tui, { call });
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("Project trust"));
		terminal.sendInput("\r");
		await expect(answer).resolves.toBe("Saved trust decision: trusted. Restart pi for this to take effect.");
		expect(calls).toEqual([
			{ type: "get_trust" },
			{ type: "set_trust", updates: [{ path: "/project", decision: true }] },
		]);
		tui.stop();
	});

	it("closes on cancel without saving", async () => {
		const { tui, terminal } = testTui();
		const calls: Array<{ type: string }> = [];
		const call = (async (command: { type: string }) => {
			calls.push(command);
			if (command.type === "get_trust") return TRUST_STATE;
			throw new Error(`unexpected command ${command.type}`);
		}) as CommandHost["call"];
		const answer = openTrustSelector(tui, { call });
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("Project trust"));
		terminal.sendInput("\x1b");
		await expect(answer).resolves.toBeUndefined();
		expect(calls.map((command) => command.type)).toEqual(["get_trust"]);
		tui.stop();
	});
});
