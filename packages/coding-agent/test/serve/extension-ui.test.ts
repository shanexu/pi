/**
 * The extension UI bridge: dialogs become request records, answers become values, and a dialog
 * nobody can answer is cancelled.
 */
import type { ExtensionUIRequest } from "@earendil-works/pi-protocol";
import { describe, expect, it } from "vitest";
import { createServerExtensionUI } from "../../src/modes/serve/extension-ui.ts";

interface SentRequest {
	id: string;
	request: ExtensionUIRequest;
}

function bridge(options: { hasClient?: boolean; requestTimeoutMs?: number } = {}) {
	const sent: SentRequest[] = [];
	const ui = createServerExtensionUI({
		send: (id, request) => sent.push({ id, request }),
		hasClient: () => options.hasClient ?? true,
		requestTimeoutMs: options.requestTimeoutMs,
	});
	return { sent, ui };
}

describe("server extension UI", () => {
	it("cancels a dialog at once when no client is attached", async () => {
		const { sent, ui } = bridge({ hasClient: false });

		await expect(ui.uiContext.confirm("title", "message")).resolves.toBe(false);
		await expect(ui.uiContext.select("title", ["a", "b"])).resolves.toBeUndefined();
		await expect(ui.uiContext.input("title")).resolves.toBeUndefined();
		expect(sent).toEqual([]);
	});

	it("sends a request record and settles with the client's answer", async () => {
		const { sent, ui } = bridge();

		const pending = ui.uiContext.select("pick one", ["a", "b"]);
		expect(sent[0]).toMatchObject({ request: { method: "select", title: "pick one", options: ["a", "b"] } });

		ui.resolve(sent[0].id, { value: "b" });
		await expect(pending).resolves.toBe("b");
	});

	it("forwards the dialog blocked kind", async () => {
		const { sent, ui } = bridge();

		const pending = ui.uiContext.confirm("delete?", "all of it", { blockedKind: "question" });
		expect(sent[0].request).toMatchObject({ method: "confirm", blockedKind: "question" });

		ui.resolve(sent[0].id, { confirmed: false });
		await expect(pending).resolves.toBe(false);
	});

	it("ignores an unknown id and a second answer", async () => {
		const { sent, ui } = bridge();

		expect(() => ui.resolve("no-such-request", { cancelled: true })).not.toThrow();

		const pending = ui.uiContext.confirm("delete?", "all of it");
		ui.resolve(sent[0].id, { confirmed: true });
		expect(() => ui.resolve(sent[0].id, { confirmed: false })).not.toThrow();
		await expect(pending).resolves.toBe(true);
	});

	it("cancels a dialog whose answer never comes", async () => {
		const { ui } = bridge({ requestTimeoutMs: 20 });

		await expect(ui.uiContext.input("title", "placeholder", { timeout: 10 })).resolves.toBeUndefined();
	});

	it("treats custom components as an unsupported no-op", async () => {
		const { sent, ui } = bridge();
		let created = false;

		const result = await ui.uiContext.custom(() => {
			created = true;
			return { render: () => [], invalidate: () => {} };
		});

		expect(result).toBeUndefined();
		expect(created).toBe(false);
		expect(sent).toEqual([]);
	});

	it("treats footer, header, and editor component factories as no-ops", () => {
		const { sent, ui } = bridge();
		let created = false;
		const factory = () => {
			created = true;
			throw new Error("component factory must not run on the server");
		};

		ui.uiContext.setFooter(factory);
		ui.uiContext.setHeader(factory);
		ui.uiContext.setEditorComponent(factory);

		expect(created).toBe(false);
		expect(ui.uiContext.getEditorComponent()).toBeUndefined();
		expect(sent).toEqual([]);
	});

	it("sends notifications and status updates without waiting for an answer", () => {
		const { sent, ui } = bridge();

		ui.uiContext.notify("saved", "warning");
		ui.uiContext.setStatus("build", "running");
		ui.uiContext.setTitle("pi");

		expect(sent.map((entry) => entry.request.method)).toEqual(["notify", "setStatus", "setTitle"]);
	});

	it("forwards working state and the hidden thinking label", () => {
		const { sent, ui } = bridge();

		ui.uiContext.setWorkingMessage("Reticulating");
		ui.uiContext.setWorkingVisible(false);
		ui.uiContext.setWorkingIndicator({ frames: ["●"], intervalMs: 200 });
		ui.uiContext.setHiddenThinkingLabel("working...");

		expect(sent.map((entry) => entry.request)).toEqual([
			{ method: "setWorkingMessage", message: "Reticulating" },
			{ method: "setWorkingVisible", visible: false },
			{ method: "setWorkingIndicator", options: { frames: ["●"], intervalMs: 200 } },
			{ method: "setHiddenThinkingLabel", label: "working..." },
		]);
	});
});
