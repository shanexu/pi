/**
 * What the footer draws, computed server-side from the session so a client needs no session internals.
 */
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";

export interface FooterUsageTotals {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
}

export interface FooterContextUsage {
	tokens: number | null;
	contextWindow: number;
	percent: number | null;
}

export interface FooterModel {
	provider: string;
	id: string;
	reasoning: boolean;
	contextWindow?: number;
}

export interface FooterState {
	cwd: string;
	sessionName?: string;
	gitBranch?: string;
	model?: FooterModel;
	/** Where the latest response went when a virtual model routes each request. */
	routedModel?: { id: string; thinkingLevel?: ThinkingLevel };
	thinkingLevel: ThinkingLevel;
	usage: FooterUsageTotals;
	latestCacheHitRate?: number;
	contextUsage?: FooterContextUsage;
	autoCompactEnabled: boolean;
	usingSubscription: boolean;
	multipleProviders: boolean;
	experimentalFeatures: boolean;
}
