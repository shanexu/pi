/**
 * Transcript notices derived from persisted entries and live events, gated by the user's notice settings.
 */
import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import type { SessionEntry } from "../../src/core/session-manager.ts";
import { liveNotices, snapshotNotices } from "../../src/modes/serve/notices.ts";

const usage = (input: number, cacheRead: number, cacheWrite: number): Usage => ({
	input,
	output: 0,
	cacheRead,
	cacheWrite,
	totalTokens: input + cacheRead + cacheWrite,
	cost: {
		input: input * 0.000001,
		output: 0,
		cacheRead: cacheRead * 0.0000001,
		cacheWrite: cacheWrite * 0.000001,
		total: input * 0.000001 + cacheRead * 0.0000001 + cacheWrite * 0.000001,
	},
});

function assistant(
	timestamp: number,
	messageUsage: Usage,
	diagnostics?: AssistantMessage["diagnostics"],
): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: "openai-completions",
		provider: "openai",
		model: "gpt",
		usage: messageUsage,
		stopReason: "stop",
		timestamp,
		...(diagnostics === undefined ? {} : { diagnostics }),
	};
}

const allNotices = { cacheMisses: true, cacheWarming: true, compactionCosts: true, reasoningDrops: true };

describe("snapshotNotices", () => {
	it("derives cache-warming and compaction-cost notices when enabled", () => {
		const entries: SessionEntry[] = [
			{
				type: "usage",
				id: "u1",
				parentId: null,
				timestamp: "2026-01-01T00:00:00.000Z",
				kind: "cache_warm",
				provider: "openai",
				model: "gpt",
				usage: usage(0, 1000, 0),
				note: "idle",
			},
			{
				type: "compaction",
				id: "c1",
				parentId: "u1",
				timestamp: "2026-01-01T00:00:01.000Z",
				summary: "summary",
				firstKeptEntryId: "u1",
				tokensBefore: 100,
				usage: usage(1000, 0, 0),
			},
		];
		const session = {
			sessionManager: { getEntries: () => entries },
			settingsManager: { getNotices: () => allNotices },
		};
		const notices = snapshotNotices(session);
		const warm = notices.get("u1");
		expect(warm).toMatchObject({ kind: "cache_warm", note: "idle" });
		if (warm?.kind !== "cache_warm") throw new Error("expected a cache warm notice");
		expect(warm.cost).toBeCloseTo(0.0001);
		expect(notices.get("c1")).toEqual({
			kind: "compaction_cost",
			text: "Compaction: 1.0k tokens billed",
		});
		expect(
			snapshotNotices({
				sessionManager: { getEntries: () => entries },
				settingsManager: {
					getNotices: () => ({
						cacheMisses: false,
						cacheWarming: false,
						compactionCosts: false,
						reasoningDrops: false,
					}),
				},
			}),
		).toEqual(new Map());
	});

	it("derives cache-miss notices for persisted assistant messages", () => {
		const previous = assistant(1, usage(0, 30_000, 0));
		const current = assistant(2, usage(40_000, 1_000, 0));
		const entries: SessionEntry[] = [
			{ type: "message", id: "m1", parentId: null, timestamp: "2026-01-01T00:00:00.000Z", message: previous },
			{ type: "message", id: "m2", parentId: "m1", timestamp: "2026-01-01T00:00:01.000Z", message: current },
		];
		const notices = snapshotNotices({
			sessionManager: { getEntries: () => entries },
			settingsManager: { getNotices: () => allNotices },
			modelRuntime: { getModel: () => ({ cost: { cacheRead: 0.1 } }) },
		});
		expect(notices.get("m2")?.kind).toBe("cache_miss");
		expect(notices.get("m2")).toMatchObject({ text: expect.stringContaining("Cache miss:") });
	});
});

describe("liveNotices", () => {
	it("notices cache misses and newly dropped reasoning on message_end", () => {
		const previous = assistant(1, usage(0, 30_000, 0), [
			{
				type: "openai_input_transformations",
				timestamp: 1,
				details: { transformations: [{ type: "reasoning", reason: "encrypted" }] },
			},
		]);
		const current = assistant(2, usage(40_000, 1_000, 0), [
			{
				type: "openai_input_transformations",
				timestamp: 2,
				details: {
					transformations: [
						{ type: "reasoning", reason: "encrypted" },
						{ type: "reasoning", reason: "item_reference" },
					],
				},
			},
		]);
		const entries: SessionEntry[] = [
			{ type: "message", id: "m1", parentId: null, timestamp: "2026-01-01T00:00:00.000Z", message: previous },
		];
		const notices = liveNotices(
			{
				sessionManager: { getEntries: () => entries, getBranch: () => entries },
				settingsManager: { getNotices: () => allNotices },
				modelRuntime: { getModel: () => ({ cost: { cacheRead: 0.1 } }) },
			},
			{ type: "message_end", message: current } as never,
		);
		expect(notices.map((notice) => notice.notice.kind)).toEqual(["cache_miss", "reasoning_drop"]);
		expect(notices[1].notice).toMatchObject({
			text: "OpenAI dropped 2 reasoning items: encrypted, item_reference (details in session)",
		});
	});
});
