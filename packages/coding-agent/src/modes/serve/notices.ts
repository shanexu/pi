/**
 * Derives transcript notices from session state and events, following the legacy interactive renderer's
 * notice rules and the user's notice settings.
 */
import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import type { WireNotice } from "@earendil-works/pi-protocol";
import { formatTokens } from "@earendil-works/pi-tui-client/components/footer";
import type { AgentSessionEvent } from "../../core/agent-session.ts";
import {
	CACHE_TTL_MS,
	type CacheMiss,
	collectCacheMisses,
	detectCacheMiss,
	type ModelPriceSource,
} from "../../core/cache-stats.ts";
import { getDroppedReasoning } from "../../core/reasoning-drop.ts";
import type { SessionEntry, UsageEntry } from "../../core/session-manager.ts";
import type { NoticeSettings } from "../../core/settings-manager.ts";

/** What notice derivation reads from a session; optional so snapshot sources without settings stay quiet. */
export interface NoticeSessionSource {
	sessionManager: { getEntries(): SessionEntry[]; getBranch?(): SessionEntry[] };
	settingsManager?: { getNotices(): NoticeSettings };
	modelRuntime?: ModelPriceSource;
}

function noticeSettings(session: NoticeSessionSource): NoticeSettings | undefined {
	return session.settingsManager?.getNotices();
}

function cacheMissNotice(miss: CacheMiss): WireNotice {
	const cost = miss.missedCost >= 0.01 ? ` (~$${miss.missedCost.toFixed(2)})` : "";
	const reBilled = `${formatTokens(miss.missedTokens)} tokens re-billed${cost}`;
	let label = "Cache miss";
	if (miss.modelChanged) {
		label = "Cache miss after model switch";
	} else if (miss.idleMs >= CACHE_TTL_MS) {
		label = `Cache miss after ${Math.round(miss.idleMs / 60_000)}m idle`;
	}
	return { kind: "cache_miss", text: `${label}: ${reBilled}` };
}

function isVisibleCacheMiss(miss: CacheMiss): boolean {
	return miss.missedTokens >= 20_000 || miss.missedCost >= 0.1;
}

function cacheWarmNotice(entry: UsageEntry): WireNotice {
	return {
		kind: "cache_warm",
		cost: entry.usage.cost.total,
		...(entry.note === undefined ? {} : { note: entry.note }),
	};
}

function compactionNotice(kind: "compaction" | "branch_summary", usage: Usage): WireNotice {
	const tokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
	const cost = usage.cost.total >= 0.01 ? ` (~$${usage.cost.total.toFixed(2)})` : "";
	const label = kind === "compaction" ? "Compaction" : "Branch summary";
	return { kind: "compaction_cost", text: `${label}: ${formatTokens(tokens)} tokens billed${cost}` };
}

function reasoningDropNotice(message: AssistantMessage, session: NoticeSessionSource): WireNotice | undefined {
	const dropped = getDroppedReasoning(message);
	if (!dropped) return undefined;
	const branch = session.sessionManager.getBranch?.() ?? session.sessionManager.getEntries();
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];
		if (entry.type === "message" && entry.message.role === "assistant") {
			const previous = getDroppedReasoning(entry.message);
			if (previous?.diagnostic === dropped.diagnostic && dropped.count <= previous.count) return undefined;
			break;
		}
	}
	const { provider, noun: nouns } = dropped.diagnostic;
	const noun = nouns[dropped.count === 1 ? 0 : 1];
	const reasons = dropped.reasons.length > 0 ? `: ${dropped.reasons.join(", ")}` : "";
	return {
		kind: "reasoning_drop",
		text: `${provider} dropped ${dropped.count} ${noun}${reasons} (details in session)`,
	};
}

function noticeForEntry(
	entry: SessionEntry,
	settings: NoticeSettings | undefined,
	cacheMisses: ReadonlyMap<AssistantMessage, CacheMiss>,
): WireNotice | undefined {
	if (entry.type === "usage") {
		return settings?.cacheWarming && entry.kind === "cache_warm" ? cacheWarmNotice(entry) : undefined;
	}
	if ((entry.type === "compaction" || entry.type === "branch_summary") && entry.usage) {
		return settings?.compactionCosts ? compactionNotice(entry.type, entry.usage) : undefined;
	}
	if (entry.type === "message" && entry.message.role === "assistant") {
		const miss = cacheMisses.get(entry.message);
		return miss ? cacheMissNotice(miss) : undefined;
	}
	return undefined;
}

/** Snapshot notices keyed by the persisted entry they follow; usage entries produce standalone notices. */
export function snapshotNotices(session: NoticeSessionSource): Map<string, WireNotice> {
	const settings = noticeSettings(session);
	const notices = new Map<string, WireNotice>();
	const entries = session.sessionManager.getEntries();
	const cacheMisses =
		settings?.cacheMisses && session.modelRuntime
			? collectCacheMisses(entries, session.modelRuntime)
			: new Map<AssistantMessage, CacheMiss>();
	for (const entry of entries) {
		const notice = noticeForEntry(entry, settings, cacheMisses);
		if (notice) notices.set(entry.id, notice);
	}
	return notices;
}

/** Notice entries to append after a live session event, in display order. */
export function liveNotices(
	session: NoticeSessionSource,
	event: AgentSessionEvent,
): { entryId: string; timestamp: string; notice: WireNotice }[] {
	const settings = noticeSettings(session);
	if (!settings) return [];
	const notices: { entryId: string; timestamp: string; notice: WireNotice }[] = [];
	if (event.type === "message_end" && event.message.role === "assistant") {
		const timestamp = new Date(event.message.timestamp).toISOString();
		if (settings.cacheMisses && session.modelRuntime) {
			const miss = detectCacheMiss(session.sessionManager.getEntries(), event.message, session.modelRuntime);
			if (miss && isVisibleCacheMiss(miss)) {
				notices.push({
					entryId: `live-${event.message.timestamp}:cache_miss`,
					timestamp,
					notice: cacheMissNotice(miss),
				});
			}
		}
		if (settings.reasoningDrops) {
			const notice = reasoningDropNotice(event.message, session);
			if (notice) {
				notices.push({ entryId: `live-${event.message.timestamp}:reasoning_drop`, timestamp, notice });
			}
		}
	}
	if (event.type === "entry_appended") {
		const entry = event.entry;
		if (entry.type === "usage" && settings.cacheWarming && entry.kind === "cache_warm") {
			notices.push({
				entryId: `${entry.id}:cache_warm`,
				timestamp: entry.timestamp,
				notice: cacheWarmNotice(entry),
			});
		} else if (
			(entry.type === "compaction" || entry.type === "branch_summary") &&
			entry.usage &&
			settings.compactionCosts
		) {
			notices.push({
				entryId: `${entry.id}:compaction_cost`,
				timestamp: entry.timestamp,
				notice: compactionNotice(entry.type, entry.usage),
			});
		}
	}
	return notices;
}
