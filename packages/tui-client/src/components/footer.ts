/**
 * The footer lines: where the session lives and what it has spent, drawn from the FooterState the server
 * computes. The interactive mode's footer component reads that state straight off the session; this one
 * renders only the data, so the same look survives the process boundary.
 */

import { isAbsolute, relative, resolve, sep } from "node:path";
import type { FooterState } from "@earendil-works/pi-protocol";
import { type Component, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { theme } from "../theme/theme.ts";

/** Compact token counts: 950, 9.5k, 12k, 1.2M. */
export function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
	return `${Math.round(count / 1000000)}M`;
}

/** The current directory with the home directory shortened to `~`. */
export function formatCwdForFooter(cwd: string, home: string | undefined): string {
	if (!home) return cwd;
	const resolvedCwd = resolve(cwd);
	const resolvedHome = resolve(home);
	const relativeToHome = relative(resolvedHome, resolvedCwd);
	const isInsideHome =
		relativeToHome === "" ||
		(relativeToHome !== ".." && !relativeToHome.startsWith(`..${sep}`) && !isAbsolute(relativeToHome));
	if (!isInsideHome) return cwd;
	return relativeToHome === "" ? "~" : `~${sep}${relativeToHome}`;
}

/** Reads a footer state off the wire; anything malformed is treated as no footer. */
export function parseFooterState(data: unknown): FooterState | undefined {
	if (typeof data !== "object" || data === null) {
		return undefined;
	}
	const value = data as Record<string, unknown>;
	const usage = value.usage;
	const thinkingLevel = value.thinkingLevel;
	if (
		typeof value.cwd !== "string" ||
		typeof value.autoCompactEnabled !== "boolean" ||
		typeof thinkingLevel !== "string" ||
		typeof usage !== "object" ||
		usage === null
	) {
		return undefined;
	}
	const usageValue = usage as Record<string, unknown>;
	if (
		typeof usageValue.input !== "number" ||
		typeof usageValue.output !== "number" ||
		typeof usageValue.cacheRead !== "number" ||
		typeof usageValue.cacheWrite !== "number" ||
		typeof usageValue.cost !== "number"
	) {
		return undefined;
	}
	const state: FooterState = {
		cwd: value.cwd,
		thinkingLevel: thinkingLevel as FooterState["thinkingLevel"],
		usage: {
			input: usageValue.input,
			output: usageValue.output,
			cacheRead: usageValue.cacheRead,
			cacheWrite: usageValue.cacheWrite,
			cost: usageValue.cost,
		},
		autoCompactEnabled: value.autoCompactEnabled,
		usingSubscription: value.usingSubscription === true,
		multipleProviders: value.multipleProviders === true,
		experimentalFeatures: value.experimentalFeatures === true,
	};
	if (typeof value.sessionName === "string") state.sessionName = value.sessionName;
	if (typeof value.gitBranch === "string") state.gitBranch = value.gitBranch;
	if (typeof value.latestCacheHitRate === "number") state.latestCacheHitRate = value.latestCacheHitRate;
	if (typeof value.model === "object" && value.model !== null) {
		const model = value.model as Record<string, unknown>;
		if (typeof model.provider === "string" && typeof model.id === "string") {
			state.model = { provider: model.provider, id: model.id, reasoning: model.reasoning === true };
			if (typeof model.contextWindow === "number") state.model.contextWindow = model.contextWindow;
		}
	}
	if (typeof value.routedModel === "object" && value.routedModel !== null) {
		const routed = value.routedModel as Record<string, unknown>;
		if (typeof routed.id === "string") {
			state.routedModel = {
				id: routed.id,
				...(typeof routed.thinkingLevel === "string"
					? { thinkingLevel: routed.thinkingLevel as FooterState["thinkingLevel"] }
					: {}),
			};
		}
	}
	if (typeof value.contextUsage === "object" && value.contextUsage !== null) {
		const context = value.contextUsage as Record<string, unknown>;
		if (typeof context.contextWindow === "number") {
			state.contextUsage = {
				tokens: typeof context.tokens === "number" ? context.tokens : null,
				contextWindow: context.contextWindow,
				percent: typeof context.percent === "number" ? context.percent : null,
			};
		}
	}
	return state;
}

function sanitizeStatusText(text: string): string {
	return text
		.replace(/[\r\n\t]/g, " ")
		.replace(/ +/g, " ")
		.trim();
}

/** The footer: directory, branch and session name, usage and model, and extension statuses. */
export class FooterComponent implements Component {
	private state: FooterState | undefined;
	private readonly extensionStatuses = new Map<string, string>();

	setState(state: FooterState | undefined): void {
		this.state = state;
	}

	/** Sets or clears one extension status line; statuses render sorted by key. */
	setExtensionStatus(key: string, text: string | undefined): void {
		if (text === undefined) {
			this.extensionStatuses.delete(key);
		} else {
			this.extensionStatuses.set(key, text);
		}
	}

	/** Clears extension statuses when the attached session switches. */
	clearExtensionStatuses(): void {
		this.extensionStatuses.clear();
	}

	/** The footer caches no rendered lines; nothing to invalidate. */
	invalidate(): void {}

	render(width: number): string[] {
		const state = this.state;
		if (state === undefined) {
			return [];
		}
		const contextWindow = state.contextUsage?.contextWindow ?? state.model?.contextWindow ?? 0;
		const contextPercentValue = state.contextUsage?.percent ?? 0;
		const contextPercent = state.contextUsage?.percent !== null ? contextPercentValue.toFixed(1) : "?";

		let pwd = formatCwdForFooter(state.cwd, process.env.HOME || process.env.USERPROFILE);
		if (state.gitBranch) {
			pwd = `${pwd} (${state.gitBranch})`;
		}
		if (state.sessionName) {
			pwd = `${pwd} • ${state.sessionName}`;
		}

		const statsParts: string[] = [];
		const usage = state.usage;
		if (usage.input) statsParts.push(`↑${formatTokens(usage.input)}`);
		if (usage.output) statsParts.push(`↓${formatTokens(usage.output)}`);
		if (usage.cacheRead) statsParts.push(`R${formatTokens(usage.cacheRead)}`);
		if (usage.cacheWrite) statsParts.push(`W${formatTokens(usage.cacheWrite)}`);
		if ((usage.cacheRead > 0 || usage.cacheWrite > 0) && state.latestCacheHitRate !== undefined) {
			statsParts.push(`CH${state.latestCacheHitRate.toFixed(1)}%`);
		}
		if (usage.cost || state.usingSubscription) {
			statsParts.push(`$${usage.cost.toFixed(3)}${state.usingSubscription ? " (sub)" : ""}`);
		}
		const autoIndicator = state.autoCompactEnabled ? " (auto)" : "";
		const contextPercentDisplay =
			contextPercent === "?"
				? `?/${formatTokens(contextWindow)}${autoIndicator}`
				: `${contextPercent}%/${formatTokens(contextWindow)}${autoIndicator}`;
		let contextPercentStr: string;
		if (contextPercentValue > 90) {
			contextPercentStr = theme.fg("error", contextPercentDisplay);
		} else if (contextPercentValue > 70) {
			contextPercentStr = theme.fg("warning", contextPercentDisplay);
		} else {
			contextPercentStr = contextPercentDisplay;
		}
		statsParts.push(contextPercentStr);
		if (state.experimentalFeatures) {
			statsParts.push(`${theme.fg("dim", "•")} ${theme.bold(theme.fg("warning", "xp"))}`);
		}
		let statsLeft = statsParts.join(" ");
		const modelName = state.model?.id || "no-model";
		let statsLeftWidth = visibleWidth(statsLeft);
		if (statsLeftWidth > width) {
			statsLeft = truncateToWidth(statsLeft, width, "...");
			statsLeftWidth = visibleWidth(statsLeft);
		}

		const minPadding = 2;
		let rightSideWithoutProvider = modelName;
		if (state.model?.reasoning) {
			const thinkingLevel = state.thinkingLevel || "off";
			rightSideWithoutProvider =
				thinkingLevel === "off" ? `${modelName} • thinking off` : `${modelName} • ${thinkingLevel}`;
		}
		if (state.routedModel) {
			const level = state.routedModel.thinkingLevel ? ` • ${state.routedModel.thinkingLevel}` : "";
			rightSideWithoutProvider += ` → ${state.routedModel.id}${level}`;
		}
		let rightSide = rightSideWithoutProvider;
		if (state.multipleProviders && state.model) {
			rightSide = `(${state.model.provider}) ${rightSideWithoutProvider}`;
			if (statsLeftWidth + minPadding + visibleWidth(rightSide) > width) {
				rightSide = rightSideWithoutProvider;
			}
		}
		const rightSideWidth = visibleWidth(rightSide);
		const totalNeeded = statsLeftWidth + minPadding + rightSideWidth;
		let statsLine: string;
		if (totalNeeded <= width) {
			const padding = " ".repeat(width - statsLeftWidth - rightSideWidth);
			statsLine = statsLeft + padding + rightSide;
		} else {
			const availableForRight = width - statsLeftWidth - minPadding;
			if (availableForRight > 0) {
				const truncatedRight = truncateToWidth(rightSide, availableForRight, "");
				const truncatedRightWidth = visibleWidth(truncatedRight);
				const padding = " ".repeat(Math.max(0, width - statsLeftWidth - truncatedRightWidth));
				statsLine = statsLeft + padding + truncatedRight;
			} else {
				statsLine = statsLeft;
			}
		}

		const dimStatsLeft = theme.fg("dim", statsLeft);
		const remainder = statsLine.slice(statsLeft.length);
		const dimRemainder = theme.fg("dim", remainder);
		const pwdLine = truncateToWidth(theme.fg("dim", pwd), width, theme.fg("dim", "..."));
		const lines = [pwdLine, dimStatsLeft + dimRemainder];
		if (this.extensionStatuses.size > 0) {
			const statusLine = Array.from(this.extensionStatuses.entries())
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([, text]) => sanitizeStatusText(text))
				.join(" ");
			lines.push(truncateToWidth(statusLine, width, theme.fg("dim", "...")));
		}
		return lines;
	}
}
