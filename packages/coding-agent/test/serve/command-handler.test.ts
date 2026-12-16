/**
 * The command handler is a behavior-preserving extraction of the RPC switch, so these tests pin
 * the outcome shapes the transports translate into responses.
 */
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { type CommandContext, dispatchCommand } from "../../src/modes/serve/command-handler.ts";
import { createHarness, type Harness } from "../suite/harness.ts";

describe("dispatchCommand", () => {
	let harness: Harness | undefined;

	afterEach(() => {
		harness?.cleanup();
		harness = undefined;
	});

	const context = (h: Harness, work: Promise<unknown>[] = []): CommandContext => ({
		// The runtime operations commands call; none of these tests reaches the real runtime.
		runtimeHost: {
			newSession: async () => ({ cancelled: false }),
			fork: async () => ({ selectedText: "", cancelled: false }),
			switchSession: async () => ({ cancelled: false }),
			importFromJsonl: async () => ({ cancelled: false }),
			services: { agentDir: h.tempDir },
		},
		getSession: () => h.session,
		trackWork: (promise) => void work.push(promise),
	});

	it("reports unknown commands instead of throwing", async () => {
		harness = await createHarness();

		const outcome = await dispatchCommand(context(harness), { type: "nope" } as never);

		expect(outcome).toEqual({ kind: "unknown", type: "nope" });
	});

	it("resolves a prompt reply through reply-later after preflight", async () => {
		harness = await createHarness();
		harness.setResponses([fauxAssistantMessage("hello")]);
		const work: Promise<unknown>[] = [];

		const outcome = await dispatchCommand(context(harness, work), { id: "1", type: "prompt", message: "hi" });

		expect(outcome.kind).toBe("reply-later");
		if (outcome.kind !== "reply-later") return;
		const reply = await outcome.reply;
		expect(reply.error).toBeUndefined();
		expect(reply.data).toMatchObject({ disposition: expect.any(String) });
		expect(work).toHaveLength(1);
	});

	it("answers get_footer with the footer state", async () => {
		harness = await createHarness();

		const outcome = await dispatchCommand(context(harness), { id: "footer", type: "get_footer" });

		expect(outcome.kind).toBe("reply");
		if (outcome.kind !== "reply") return;
		expect(outcome.data).toMatchObject({
			thinkingLevel: "off",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
			autoCompactEnabled: true,
		});
	});

	it("answers a reply command with its data", async () => {
		harness = await createHarness();

		const outcome = await dispatchCommand(context(harness), { id: "2", type: "get_state" });

		expect(outcome.kind).toBe("reply");
		if (outcome.kind !== "reply") return;
		expect(outcome.data).toMatchObject({ sessionId: harness.session.sessionId, isStreaming: false });
	});

	it("answers get_settings with the live settings view", async () => {
		harness = await createHarness();

		const outcome = await dispatchCommand(context(harness), { id: "settings", type: "get_settings" });

		expect(outcome.kind).toBe("reply");
		if (outcome.kind !== "reply") return;
		expect(outcome.data).toMatchObject({
			steeringMode: harness.session.steeringMode,
			thinkingLevel: "medium",
			showImages: true,
			availableThemes: expect.arrayContaining(["dark"]),
		});
	});

	it("applies set_setting to the session and returns the new view", async () => {
		harness = await createHarness();

		const outcome = await dispatchCommand(context(harness), {
			id: "set",
			type: "set_setting",
			change: { key: "steering_mode", value: "all" },
		});

		expect(outcome.kind).toBe("reply");
		if (outcome.kind !== "reply") return;
		expect(harness.session.steeringMode).toBe("all");
		expect(outcome.data).toMatchObject({ steeringMode: "all" });
	});

	it("answers get_themes and persists a set_theme selection", async () => {
		harness = await createHarness();

		const before = await dispatchCommand(context(harness), { id: "themes", type: "get_themes" });
		expect(before.kind).toBe("reply");
		if (before.kind !== "reply") return;
		const themes = (before.data as { themes: string[]; current: string }).themes;
		expect(themes.length).toBeGreaterThan(0);

		const after = await dispatchCommand(context(harness), {
			id: "theme",
			type: "set_theme",
			theme: "light",
		});
		expect(after.kind).toBe("reply");
		if (after.kind !== "reply") return;
		expect(after.data).toMatchObject({ current: "light" });
		expect(harness.settingsManager.getThemeSetting()).toBe("light");
	});

	it("answers get_trust with the selector options", async () => {
		harness = await createHarness();

		const outcome = await dispatchCommand(context(harness), { id: "trust", type: "get_trust" });

		expect(outcome.kind).toBe("reply");
		if (outcome.kind !== "reply") return;
		expect(outcome.data).toMatchObject({
			projectTrusted: harness.settingsManager.isProjectTrusted(),
			options: expect.arrayContaining([expect.objectContaining({ label: "Trust" })]),
		});
	});

	it("answers get_changelog with the changelog markdown", async () => {
		harness = await createHarness();

		const outcome = await dispatchCommand(context(harness), { id: "changelog", type: "get_changelog" });

		expect(outcome.kind).toBe("reply");
		if (outcome.kind !== "reply") return;
		expect((outcome.data as { markdown: string }).markdown).toContain("#");
	});

	it("answers a rejected command with an error", async () => {
		harness = await createHarness();

		const outcome = await dispatchCommand(context(harness), { id: "3", type: "set_session_name", name: "  " });

		expect(outcome).toEqual({ kind: "error", error: "Session name cannot be empty" });
	});
});
