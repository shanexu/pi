/**
 * The command handler is a behavior-preserving extraction of the RPC switch, so these tests pin
 * the outcome shapes the transports translate into responses.
 */

import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { WireTrustState } from "@earendil-works/pi-protocol";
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
			diagnostics: [],
			modelFallbackMessage: undefined,
			takeUnreportedDiagnostics: () => [],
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

	it("answers get_startup with resources, model scope and unreported diagnostics", async () => {
		harness = await createHarness();
		const ctx = context(harness);
		ctx.runtimeHost.takeUnreportedDiagnostics = () => [{ type: "warning", message: "runtime warning" }];
		ctx.runtimeHost.modelFallbackMessage = "fallback model";

		const outcome = await dispatchCommand(ctx, { id: "startup", type: "get_startup" });

		expect(outcome.kind).toBe("reply");
		if (outcome.kind !== "reply") return;
		expect(outcome.data).toMatchObject({
			modelScope: expect.any(Array),
			context: expect.any(Array),
			skills: expect.any(Array),
			prompts: expect.any(Array),
			extensions: expect.any(Array),
			diagnostics: expect.arrayContaining([
				{ category: "runtime", type: "warning", message: "runtime warning" },
				{ category: "runtime", type: "warning", message: "fallback model" },
			]),
		});
	});

	it("reports an unnotified crash once in get_startup", async () => {
		harness = await createHarness();
		writeFileSync(
			join(harness.tempDir, "crashes.json"),
			JSON.stringify([
				{
					timestamp: new Date().toISOString(),
					version: "test",
					kind: "uncaught_exception",
					message: "boom",
					stack: null,
					sessionFile: null,
					cwd: "/tmp",
				},
			]),
		);
		const ctx = context(harness);

		const first = await dispatchCommand(ctx, { id: "startup-1", type: "get_startup" });
		expect(first.kind).toBe("reply");
		if (first.kind !== "reply") return;
		expect(first.data).toMatchObject({ crash: { kind: "uncaught_exception", message: "boom" } });

		const second = await dispatchCommand(ctx, { id: "startup-2", type: "get_startup" });
		expect(second.kind).toBe("reply");
		if (second.kind !== "reply") return;
		expect((second.data as { crash?: unknown }).crash).toBeUndefined();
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

	it("prepares a bug report, archives it, and clears the crash log", async () => {
		harness = await createHarness();
		const crashPath = join(harness.tempDir, "crashes.json");
		writeFileSync(
			crashPath,
			JSON.stringify([
				{
					timestamp: new Date().toISOString(),
					version: "test",
					kind: "uncaught_exception",
					message: "boom",
					stack: null,
					sessionFile: null,
					cwd: "/tmp",
				},
			]),
		);
		const ctx = context(harness);

		const contextOutcome = await dispatchCommand(ctx, { id: "bug-context", type: "get_bug_report_context" });
		expect(contextOutcome.kind).toBe("reply");
		if (contextOutcome.kind !== "reply") return;
		expect(contextOutcome.data).toMatchObject({ crashes: 1 });

		const prepared = await dispatchCommand(ctx, {
			id: "bug-prepare",
			type: "prepare_bug_report",
			hint: "editor froze",
			includeSession: false,
			includeSummary: false,
		});
		expect(prepared.kind).toBe("reply");
		if (prepared.kind !== "reply") return;
		const reportId = (prepared.data as { id: string }).id;

		const delivered = await dispatchCommand(ctx, {
			id: "bug-deliver",
			type: "deliver_bug_report",
			reportId,
			delivery: "zip",
		});
		expect(delivered.kind).toBe("reply");
		if (delivered.kind !== "reply") return;
		const result = delivered.data as { kind: string; id: string; path: string };
		expect(result.kind).toBe("zip");
		expect(result.id).toBe(reportId);
		expect(existsSync(result.path)).toBe(true);
		try {
			expect(existsSync(crashPath)).toBe(false);
			const entries = harness.session.sessionManager.getEntries();
			expect(entries.some((entry) => entry.type === "custom" && entry.customType === "pi.bug-report")).toBe(true);
		} finally {
			rmSync(result.path, { force: true });
		}
	});

	it("answers get_available_models and rejects an unknown set_model", async () => {
		harness = await createHarness();

		const models = await dispatchCommand(context(harness), { id: "models", type: "get_available_models" });
		expect(models.kind).toBe("reply");
		if (models.kind !== "reply") return;
		expect((models.data as { models: unknown[] }).models.length).toBeGreaterThan(0);

		const unknown = await dispatchCommand(context(harness), {
			id: "model",
			type: "set_model",
			provider: "no",
			modelId: "such",
		});
		expect(unknown).toEqual({ kind: "error", error: "Model not found: no/such" });
	});

	it("sets and lists thinking levels", async () => {
		harness = await createHarness({ models: [{ id: "faux-reasoner", name: "faux-reasoner", reasoning: true }] });
		const model = harness.models[0];
		await dispatchCommand(context(harness), {
			id: "model",
			type: "set_model",
			provider: model.provider,
			modelId: model.id,
		});

		const levels = await dispatchCommand(context(harness), {
			id: "levels",
			type: "get_available_thinking_levels",
		});
		expect(levels.kind).toBe("reply");
		if (levels.kind !== "reply") return;
		expect((levels.data as { levels: string[] }).levels).toContain("high");

		await dispatchCommand(context(harness), { id: "set", type: "set_thinking_level", level: "high" });
		expect(harness.session.thinkingLevel).toBe("high");
	});

	it("lists the session's messages and commands", async () => {
		harness = await createHarness();

		const messages = await dispatchCommand(context(harness), { id: "messages", type: "get_messages" });
		expect(messages.kind).toBe("reply");
		if (messages.kind !== "reply") return;
		expect(messages.data).toEqual({ messages: harness.session.messages });

		const commands = await dispatchCommand(context(harness), { id: "commands", type: "get_commands" });
		expect(commands.kind).toBe("reply");
		if (commands.kind !== "reply") return;
		const list = (commands.data as { commands: Array<{ name: string; source: string }> }).commands;
		expect(Array.isArray(list)).toBe(true);
		for (const command of list) {
			expect(command.name.length).toBeGreaterThan(0);
			expect(["extension", "prompt", "skill", "command"]).toContain(command.source);
		}
	});

	it("returns no argument completions for a command without a completion provider", async () => {
		harness = await createHarness();

		const outcome = await dispatchCommand(context(harness), {
			id: "complete",
			type: "get_argument_completions",
			command: "unknown",
			argumentPrefix: "",
		});

		expect(outcome).toEqual({ kind: "reply", data: { items: null } });
	});

	it("renames the session and reports the new name through get_state", async () => {
		harness = await createHarness();

		const renamed = await dispatchCommand(context(harness), {
			id: "name",
			type: "set_session_name",
			name: "  focused session  ",
		});
		expect(renamed).toEqual({ kind: "reply" });
		expect(harness.session.sessionName).toBe("focused session");

		const state = await dispatchCommand(context(harness), { id: "state", type: "get_state" });
		expect(state.kind).toBe("reply");
		if (state.kind !== "reply") return;
		expect(state.data).toMatchObject({ sessionName: "focused session" });
	});

	it("refuses to clone an empty session", async () => {
		harness = await createHarness();

		const outcome = await dispatchCommand(context(harness), { id: "clone", type: "clone" });

		expect(outcome).toEqual({ kind: "error", error: "Cannot clone session: no current entry selected" });
	});

	it("answers entries, tree, fork messages and last assistant text for an empty session", async () => {
		harness = await createHarness();

		const entries = await dispatchCommand(context(harness), { id: "entries", type: "get_entries" });
		expect(entries).toEqual({ kind: "reply", data: { entries: [], leafId: null } });

		const tree = await dispatchCommand(context(harness), { id: "tree", type: "get_tree" });
		expect(tree).toEqual({ kind: "reply", data: { tree: [], leafId: null } });

		const forks = await dispatchCommand(context(harness), { id: "forks", type: "get_fork_messages" });
		expect(forks).toEqual({ kind: "reply", data: { messages: [] } });

		const last = await dispatchCommand(context(harness), {
			id: "last",
			type: "get_last_assistant_text",
		});
		expect(last).toEqual({ kind: "reply", data: { text: null } });
	});

	it("reads and writes the scoped models setting", async () => {
		harness = await createHarness({ models: [{ id: "m1" }, { id: "m2" }] });

		const before = await dispatchCommand(context(harness), { id: "scoped", type: "get_scoped_models" });
		expect(before.kind).toBe("reply");
		if (before.kind !== "reply") return;
		const available = (before.data as { availableModels: Array<{ provider: string; id: string }> }).availableModels;
		const ids = available.map((model) => `${model.provider}/${model.id}`);
		expect(ids.length).toBeGreaterThan(1);

		const after = await dispatchCommand(context(harness), {
			id: "set-scoped",
			type: "set_scoped_models",
			enabledModelIds: [ids[0]!],
		});
		expect(after.kind).toBe("reply");
		if (after.kind !== "reply") return;
		expect(after.data).toMatchObject({ enabledModelIds: [ids[0]!] });

		const all = await dispatchCommand(context(harness), {
			id: "set-all",
			type: "set_scoped_models",
			enabledModelIds: ids,
		});
		expect(all.kind).toBe("reply");
		if (all.kind !== "reply") return;
		expect(all.data).toMatchObject({ enabledModelIds: null });
	});

	it("saves a trust decision returned by set_trust", async () => {
		harness = await createHarness();
		const initial = await dispatchCommand(context(harness), { id: "trust", type: "get_trust" });
		expect(initial.kind).toBe("reply");
		if (initial.kind !== "reply") return;
		const state = initial.data as WireTrustState;
		const trusted = state.options.find((option) => option.trusted);
		expect(trusted).toBeDefined();
		if (!trusted) return;

		const outcome = await dispatchCommand(context(harness), {
			id: "set-trust",
			type: "set_trust",
			updates: trusted.updates,
		});
		expect(outcome.kind).toBe("reply");
		if (outcome.kind !== "reply") return;
		expect(outcome.data).toMatchObject({
			cwd: state.cwd,
			savedDecision: { path: state.cwd, decision: true },
		});
	});

	it("answers a rejected command with an error", async () => {
		harness = await createHarness();

		const outcome = await dispatchCommand(context(harness), { id: "3", type: "set_session_name", name: "  " });

		expect(outcome).toEqual({ kind: "error", error: "Session name cannot be empty" });
	});
});
