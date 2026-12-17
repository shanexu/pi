import type { FooterState } from "@earendil-works/pi-protocol";
import { beforeEach, describe, expect, it } from "vitest";
import { FooterComponent, formatCwdForFooter, formatTokens, parseFooterState } from "../src/components/footer.ts";
import { initTheme } from "../src/theme/theme.ts";

const state: FooterState = {
	cwd: "/work/project",
	sessionName: "demo",
	gitBranch: "main",
	model: { provider: "faux", id: "faux-model", reasoning: true },
	thinkingLevel: "high",
	usage: { input: 1200, output: 300, cacheRead: 400, cacheWrite: 0, cost: 0.012 },
	latestCacheHitRate: 25,
	contextUsage: { tokens: 12_000, contextWindow: 200_000, percent: 6 },
	autoCompactEnabled: false,
	usingSubscription: false,
	multipleProviders: false,
	experimentalFeatures: false,
};

describe("parseFooterState", () => {
	it("accepts the state the server builds and drops unknown fields", () => {
		expect(parseFooterState({ ...state, extra: true })).toEqual(state);
	});

	it("rejects data that is not footer state", () => {
		expect(parseFooterState(undefined)).toBeUndefined();
		expect(parseFooterState({ cwd: 1 })).toBeUndefined();
		expect(parseFooterState({ ...state, usage: { input: "x" } })).toBeUndefined();
	});
});

describe("FooterComponent", () => {
	beforeEach(() => initTheme(undefined, false));

	it("draws the two footer lines from state alone", () => {
		const footer = new FooterComponent();
		footer.setState(state);
		const lines = footer.render(100);
		expect(lines).toHaveLength(2);
		expect(lines[0]).toContain("/work/project (main) • demo");
		expect(lines[1]).toContain("↑1.2k ↓300 R400 CH25.0% $0.012 6.0%/200k");
		expect(lines[1]).toContain("faux-model • high");
	});

	it("renders nothing before the first footer arrives", () => {
		expect(new FooterComponent().render(80)).toEqual([]);
	});

	it("adds a sorted, sanitized extension status line and clears it", () => {
		const footer = new FooterComponent();
		footer.setState(state);
		footer.setExtensionStatus("zeta", "second");
		footer.setExtensionStatus("alpha", " first\n line ");
		const lines = footer.render(100);
		expect(lines).toHaveLength(3);
		expect(lines[2]).toContain("first line second");

		footer.setExtensionStatus("alpha", undefined);
		expect(footer.render(100)[2]).toContain("second");
		footer.clearExtensionStatuses();
		expect(footer.render(100)).toHaveLength(2);
	});
});

describe("footer formatting", () => {
	it("summarises token counts", () => {
		expect([formatTokens(950), formatTokens(9500), formatTokens(12_000), formatTokens(1_200_000)]).toEqual([
			"950",
			"9.5k",
			"12k",
			"1.2M",
		]);
	});

	it("shortens the home directory", () => {
		expect(formatCwdForFooter("/home/u/work", "/home/u")).toBe("~/work");
		expect(formatCwdForFooter("/other", "/home/u")).toBe("/other");
	});
});
