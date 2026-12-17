/**
 * Builds the footer state a client draws from a session: the same numbers and labels the interactive
 * footer computes, reduced to plain data so a client in another process needs no session internals.
 */
import type { FooterState, FooterUsageTotals } from "@earendil-works/pi-protocol";
import type { AgentSession } from "../../core/agent-session.ts";
import { areExperimentalFeaturesEnabled } from "../../core/experimental.ts";
import { readGitBranch } from "../../core/footer-data-provider.ts";
import { addUsageToTotals, createUsageTotals } from "../../core/usage-totals.ts";

/** The footer state of one session; reads the session and its model runtime, keeps nothing. */
export function buildFooterState(session: AgentSession): FooterState {
	const usageTotals = createUsageTotals();
	let latestCacheHitRate: number | undefined;
	for (const entry of session.sessionManager.getEntries()) {
		if (entry.type === "usage") {
			addUsageToTotals(usageTotals, entry.usage);
		} else if (entry.type === "message" && entry.message.role === "assistant") {
			addUsageToTotals(usageTotals, entry.message.usage);
			const latestPromptTokens =
				entry.message.usage.input + entry.message.usage.cacheRead + entry.message.usage.cacheWrite;
			latestCacheHitRate =
				latestPromptTokens > 0 ? (entry.message.usage.cacheRead / latestPromptTokens) * 100 : undefined;
		} else if (entry.type === "message" && entry.message.role === "toolResult" && entry.message.usage) {
			addUsageToTotals(usageTotals, entry.message.usage);
		} else if ((entry.type === "branch_summary" || entry.type === "compaction") && entry.usage) {
			addUsageToTotals(usageTotals, entry.usage);
		}
	}
	const usage: FooterUsageTotals = {
		input: usageTotals.input,
		output: usageTotals.output,
		cacheRead: usageTotals.cacheRead,
		cacheWrite: usageTotals.cacheWrite,
		cost: usageTotals.cost,
	};

	const cwd = session.sessionManager.getCwd();
	const model = session.state.model;
	const state: FooterState = {
		cwd,
		thinkingLevel: session.thinkingLevel,
		usage,
		autoCompactEnabled: session.autoCompactionEnabled,
		usingSubscription: model
			? model.provider === "kimi-coding" || session.modelRuntime.isUsingSubscription(model.provider)
			: false,
		multipleProviders:
			new Set(session.modelRuntime.getAvailableSnapshot().map((available) => available.provider)).size > 1,
		experimentalFeatures: areExperimentalFeaturesEnabled(),
	};
	const sessionName = session.sessionManager.getSessionName();
	if (sessionName) state.sessionName = sessionName;
	const branch = readGitBranch(cwd);
	if (branch) state.gitBranch = branch;
	if (model) {
		state.model = { provider: model.provider, id: model.id, reasoning: model.reasoning };
		if (model.contextWindow !== undefined) state.model.contextWindow = model.contextWindow;
	}
	const routed = session.routedModel;
	if (routed) {
		state.routedModel = {
			id: routed.model.id,
			...(routed.thinkingLevel === undefined ? {} : { thinkingLevel: routed.thinkingLevel }),
		};
	}
	if (latestCacheHitRate !== undefined) state.latestCacheHitRate = latestCacheHitRate;
	const contextUsage = session.getContextUsage();
	if (contextUsage !== undefined) {
		state.contextUsage = {
			tokens: contextUsage.tokens,
			contextWindow: contextUsage.contextWindow,
			percent: contextUsage.percent,
		};
	}
	return state;
}
