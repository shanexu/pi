/**
 * The terminal side of the extension UI bridge: a request becomes a dialog or a slot update.
 */

import { TuiMainScreen } from "@earendil-works/pi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { closeExtensionUIDialogs, type ExtensionUISlots, handleExtensionUIRequest } from "../src/extension-ui.ts";
import { initTheme } from "../src/theme/theme.ts";

/** Records what the request asked the layout to show. */
function recordingSlots(): ExtensionUISlots & { calls: string[] } {
	const calls: string[] = [];
	return {
		calls,
		setStatus: (key, text) => calls.push(`status ${key} ${text ?? "null"}`),
		setWidget: (key, lines, placement) =>
			calls.push(`widget ${key} ${lines === undefined ? "null" : lines.length} ${placement}`),
		setTitle: (title) => calls.push(`title ${title}`),
		notify: (message, type) => calls.push(`notify ${type ?? "info"} ${message}`),
		setEditorText: (text) => calls.push(`text ${text}`),
		setWorkingMessage: (message) => calls.push(`workingMessage ${message ?? "default"}`),
		setWorkingVisible: (visible) => calls.push(`workingVisible ${visible}`),
		setWorkingIndicator: (options) => calls.push(`workingIndicator ${options?.frames?.join("|") ?? "default"}`),
		setHiddenThinkingLabel: (label) => calls.push(`hiddenThinkingLabel ${label ?? "default"}`),
		setBlocked: (status) =>
			calls.push(`blocked ${status === undefined ? "none" : `${status.kind} ${status.message}`}`),
	};
}

/** A started TUI on a virtual terminal, which is what the dialogs attach to. */
function testTui(): { tui: TuiMainScreen; terminal: VirtualTerminal } {
	const terminal = new VirtualTerminal(80, 24);
	const tui = new TuiMainScreen(terminal, false);
	tui.start();
	return { tui, terminal };
}

describe("extension UI requests", () => {
	beforeEach(() => initTheme(undefined, false));

	it("answers a select with the highlighted option", async () => {
		const { tui, terminal } = testTui();
		const slots = recordingSlots();
		const answer = handleExtensionUIRequest(
			tui,
			{ method: "select", title: "Pick one", options: ["alpha", "beta"] },
			slots,
		);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("beta"));
		terminal.sendInput("\r");
		await expect(answer).resolves.toEqual({ value: "alpha" });
		tui.stop();
	});

	it("dismisses an open dialog when the session switches and leaves its answer pending", async () => {
		const { tui, terminal } = testTui();
		const slots = recordingSlots();
		const answer = handleExtensionUIRequest(
			tui,
			{ method: "select", title: "Pick one", options: ["alpha", "beta"] },
			slots,
		);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("beta"));
		let settled = false;
		void answer.then(() => {
			settled = true;
		});

		closeExtensionUIDialogs(tui);
		await new Promise((resolve) => setTimeout(resolve, 20));

		expect(terminal.getViewport().join("\n")).not.toContain("beta");
		expect(settled).toBe(false);
		tui.stop();
	});

	it("moves the highlight and answers the second option", async () => {
		const { tui, terminal } = testTui();
		const answer = handleExtensionUIRequest(
			tui,
			{ method: "select", title: "Pick one", options: ["alpha", "beta"] },
			recordingSlots(),
		);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("beta"));
		terminal.sendInput("\u001b[B");
		terminal.sendInput("\r");
		await expect(answer).resolves.toEqual({ value: "beta" });
		tui.stop();
	});

	it("answers a confirm with a boolean", async () => {
		const { tui, terminal } = testTui();
		const answer = handleExtensionUIRequest(
			tui,
			{ method: "confirm", title: "Delete?", message: "This cannot be undone" },
			recordingSlots(),
		);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("Delete?"));
		terminal.sendInput("\r");
		await expect(answer).resolves.toEqual({ confirmed: true });
		tui.stop();
	});

	it("answers an input with what was typed", async () => {
		const { tui, terminal } = testTui();
		const answer = handleExtensionUIRequest(
			tui,
			{ method: "input", title: "Name", placeholder: "type here" },
			recordingSlots(),
		);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("Name"));
		terminal.sendInput("pi");
		terminal.sendInput("\r");
		await expect(answer).resolves.toEqual({ value: "pi" });
		tui.stop();
	});

	it("cancels a dialog on escape", async () => {
		const { tui, terminal } = testTui();
		const answer = handleExtensionUIRequest(
			tui,
			{ method: "select", title: "Pick one", options: ["alpha"] },
			recordingSlots(),
		);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("alpha"));
		terminal.sendInput("\u001b");
		await expect(answer).resolves.toEqual({ cancelled: true });
		tui.stop();
	});

	it("answers a cancel for a dialog whose timeout passed", async () => {
		const { tui } = testTui();
		const answer = handleExtensionUIRequest(
			tui,
			{ method: "select", title: "Pick one", options: ["alpha"], timeout: 5 },
			recordingSlots(),
		);
		await expect(answer).resolves.toEqual({ cancelled: true });
		tui.stop();
	});

	it("shows the confirm message under the title", async () => {
		const { tui, terminal } = testTui();
		const answer = handleExtensionUIRequest(
			tui,
			{ method: "confirm", title: "Delete?", message: "This cannot be undone" },
			recordingSlots(),
		);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("This cannot be undone"));
		terminal.sendInput("\u001b");
		await expect(answer).resolves.toEqual({ cancelled: true });
		tui.stop();
	});

	it("shows an input placeholder until text is typed", async () => {
		const { tui, terminal } = testTui();
		const answer = handleExtensionUIRequest(
			tui,
			{ method: "input", title: "Name", placeholder: "type here" },
			recordingSlots(),
		);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("type here"));
		terminal.sendInput("pi");
		terminal.sendInput("\r");
		await expect(answer).resolves.toEqual({ value: "pi" });
		tui.stop();
	});

	it("stacks dialogs, hiding the previous one until the top closes", async () => {
		const { tui, terminal } = testTui();
		const slots = recordingSlots();
		const first = handleExtensionUIRequest(
			tui,
			{ method: "select", title: "Pick one", options: ["alpha", "beta"] },
			slots,
		);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("alpha"));

		const second = handleExtensionUIRequest(
			tui,
			{ method: "confirm", title: "Delete?", message: "This cannot be undone" },
			slots,
		);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("Delete?"));
		expect(terminal.getViewport().join("\n")).not.toContain("alpha");

		terminal.sendInput("\r");
		await expect(second).resolves.toEqual({ confirmed: true });
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("alpha"));
		terminal.sendInput("\u001b");
		await expect(first).resolves.toEqual({ cancelled: true });
		tui.stop();
	});

	it("reports blocked status for the top dialog and clears it on close", async () => {
		const { tui, terminal } = testTui();
		const slots = recordingSlots();
		const first = handleExtensionUIRequest(tui, { method: "select", title: "Pick one", options: ["alpha"] }, slots);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("alpha"));
		const second = handleExtensionUIRequest(tui, { method: "input", title: "Sign in", blockedKind: "auth" }, slots);
		await waitFor(tui, () => terminal.getViewport().join("\n").includes("Sign in"));
		terminal.sendInput("\u001b");
		await expect(second).resolves.toEqual({ cancelled: true });
		terminal.sendInput("\u001b");
		await expect(first).resolves.toEqual({ cancelled: true });

		expect(slots.calls.filter((call) => call.startsWith("blocked "))).toEqual([
			"blocked question Pick one",
			"blocked auth Sign in",
			"blocked question Pick one",
			"blocked none",
		]);
		tui.stop();
	});

	it("routes the slot methods instead of opening a dialog", async () => {
		const { tui } = testTui();
		const slots = recordingSlots();
		await expect(
			handleExtensionUIRequest(tui, { method: "notify", message: "saved", notifyType: "warning" }, slots),
		).resolves.toBeUndefined();
		await expect(
			handleExtensionUIRequest(tui, { method: "setStatus", statusKey: "k", statusText: undefined }, slots),
		).resolves.toBeUndefined();
		await expect(
			handleExtensionUIRequest(
				tui,
				{ method: "setWidget", widgetKey: "w", widgetLines: undefined, widgetPlacement: "belowEditor" },
				slots,
			),
		).resolves.toBeUndefined();
		await expect(
			handleExtensionUIRequest(tui, { method: "setTitle", title: "pi: work" }, slots),
		).resolves.toBeUndefined();
		await expect(
			handleExtensionUIRequest(tui, { method: "set_editor_text", text: "hello" }, slots),
		).resolves.toBeUndefined();
		await expect(
			handleExtensionUIRequest(tui, { method: "setWorkingMessage", message: "Reticulating" }, slots),
		).resolves.toBeUndefined();
		await expect(
			handleExtensionUIRequest(tui, { method: "setWorkingVisible", visible: false }, slots),
		).resolves.toBeUndefined();
		await expect(
			handleExtensionUIRequest(tui, { method: "setWorkingIndicator", options: { frames: ["●", "○"] } }, slots),
		).resolves.toBeUndefined();
		await expect(
			handleExtensionUIRequest(tui, { method: "setHiddenThinkingLabel", label: "working..." }, slots),
		).resolves.toBeUndefined();
		expect(slots.calls).toEqual([
			"notify warning saved",
			"status k null",
			"widget w null belowEditor",
			"title pi: work",
			"text hello",
			"workingMessage Reticulating",
			"workingVisible false",
			"workingIndicator ●|○",
			"hiddenThinkingLabel working...",
		]);
		tui.stop();
	});
});

/** Polls until the dialog is on screen, driving a frame each time; rendering is asynchronous here. */
async function waitFor(tui: TuiMainScreen, condition: () => boolean, timeoutMs = 2000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) {
			throw new Error("the dialog did not render");
		}
		tui.renderNow();
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}
