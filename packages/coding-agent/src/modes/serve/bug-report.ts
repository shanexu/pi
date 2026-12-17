/**
 * Server-side `/bug` operations: describe the crash context, ask the session model for a summary,
 * prepare the report bundle, and upload or archive it on the machine that owns the session.
 */
import * as path from "node:path";
import type { Command, CommandResultMap, WireBugReportDeliveryResult } from "@earendil-works/pi-protocol";
import { getAuthCredential } from "../../cli/auth-command.ts";
import type { AgentSession } from "../../core/agent-session.ts";
import {
	BUG_REPORT_CUSTOM_ENTRY_TYPE,
	type BugReportBundle,
	type BugReportSessionEntryData,
	bugReportArchiveFileName,
	collectBugReportDiagnostics,
	collectBugReportMetadata,
	writeBugReportArchive,
} from "../../core/bug-report.ts";
import { uploadBugReport } from "../../core/bug-report-upload.ts";
import { clearCrashLog, readCrashLog } from "../../core/crash-log.ts";
import { getRadiusGatewayUrl, RADIUS_PROVIDER_ID } from "../../core/radius.ts";
import { serializeSessionBranch } from "../../core/session-export.ts";
import { createShareTrailingEntries } from "../../core/session-share.ts";
import type { CommandContext, CommandOutcome } from "./command-handler.ts";

export type BugReportCommand = Extract<
	Command,
	{
		type:
			| "get_bug_report_context"
			| "summarize_bug_report"
			| "abort_bug_report"
			| "prepare_bug_report"
			| "deliver_bug_report";
	}
>;

interface PendingReport {
	session: AgentSession;
	bundle: BugReportBundle;
	controller: AbortController;
}

interface BugReportState {
	summaries: Map<string, AbortController>;
	reports: Map<string, PendingReport>;
}

interface PrepareOptions {
	hint?: string;
	includeSession: boolean;
	includeSummary: boolean;
	summary?: string;
}

const states = new WeakMap<CommandContext["runtimeHost"], BugReportState>();

function stateOf(ctx: CommandContext): BugReportState {
	let state = states.get(ctx.runtimeHost);
	if (!state) {
		state = { summaries: new Map(), reports: new Map() };
		states.set(ctx.runtimeHost, state);
	}
	return state;
}

function reply<K extends keyof CommandResultMap>(_type: K, data: CommandResultMap[K]): CommandOutcome {
	return { kind: "reply", data };
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function crashLogPath(ctx: CommandContext): string {
	return path.join(ctx.runtimeHost.services.agentDir, "crashes.json");
}

/** Handle one bug-report command; returns undefined for command types outside this flow. */
export async function handleBugReportCommand(ctx: CommandContext, command: BugReportCommand): Promise<CommandOutcome> {
	const state = stateOf(ctx);

	switch (command.type) {
		case "get_bug_report_context": {
			const session = ctx.getSession();
			return reply("get_bug_report_context", {
				modelName: session.model?.name ?? "the current model",
				modelProvider: session.model?.provider,
				gatewayHost: new URL(getRadiusGatewayUrl()).host,
				offline: Boolean(process.env.PI_OFFLINE),
				crashes: readCrashLog(crashLogPath(ctx)).length,
				sessionFile: session.sessionFile,
			});
		}

		case "summarize_bug_report": {
			const session = ctx.getSession();
			const controller = new AbortController();
			state.summaries.set(command.abortId, controller);
			try {
				const summary = await session.summarizeForBugReport({ hint: command.hint, signal: controller.signal });
				return reply("summarize_bug_report", { summary });
			} catch (error: unknown) {
				if (controller.signal.aborted) return reply("summarize_bug_report", { summary: "" });
				return { kind: "error", error: `Failed to write bug report summary: ${messageOf(error)}` };
			} finally {
				if (state.summaries.get(command.abortId) === controller) state.summaries.delete(command.abortId);
			}
		}

		case "abort_bug_report": {
			state.summaries.get(command.abortId)?.abort();
			state.summaries.delete(command.abortId);
			const pending = state.reports.get(command.abortId);
			pending?.controller.abort();
			return { kind: "reply" };
		}

		case "prepare_bug_report": {
			const session = ctx.getSession();
			try {
				const bundle = buildBundle(session, ctx, command);
				state.reports.set(bundle.metadata.id, { session, bundle, controller: new AbortController() });
				return reply("prepare_bug_report", { id: bundle.metadata.id });
			} catch (error: unknown) {
				return { kind: "error", error: `Failed to build bug report: ${messageOf(error)}` };
			}
		}

		case "deliver_bug_report": {
			const pending = state.reports.get(command.reportId);
			if (!pending) {
				return { kind: "error", error: "Bug report is no longer available." };
			}
			if (command.delivery === "upload") {
				const result = await uploadReport(ctx, pending);
				if (result.kind !== "upload-failed") state.reports.delete(command.reportId);
				return reply("deliver_bug_report", result);
			}
			const result = await exportReport(ctx, pending);
			state.reports.delete(command.reportId);
			return reply("deliver_bug_report", result);
		}
	}
}

function buildBundle(session: AgentSession, ctx: CommandContext, options: PrepareOptions): BugReportBundle {
	const extensions = session.resourceLoader.getExtensions();
	return {
		metadata: collectBugReportMetadata({
			hint: options.hint,
			sessionId: session.sessionId,
			cwd: session.sessionManager.getCwd(),
			includeSession: options.includeSession,
			includeSummary: options.summary !== undefined,
			messageCount: session.messages.length,
			model: session.model,
			modelRuntime: session.modelRuntime,
			thinkingLevel: session.thinkingLevel,
			extensions: extensions.extensions,
			extensionErrors: extensions.errors,
			globalSettings: session.settingsManager.getGlobalSettings(),
			projectSettings: session.settingsManager.getProjectSettings(),
		}),
		diagnostics: collectBugReportDiagnostics(session.sessionManager, readCrashLog(crashLogPath(ctx))),
		summary: options.summary,
		sessionJsonl: options.includeSession
			? serializeSessionBranch(session.sessionManager, (parentId, timestamp) =>
					createShareTrailingEntries(session, parentId, timestamp),
				)
			: undefined,
	};
}

async function uploadReport(ctx: CommandContext, pending: PendingReport): Promise<WireBugReportDeliveryResult> {
	if (process.env.PI_OFFLINE) {
		return {
			kind: "failed",
			error: "Uploading bug reports requires online mode. Use Export as Zip instead.",
		};
	}
	const session = pending.session;
	try {
		const provider = session.modelRuntime.getProvider(RADIUS_PROVIDER_ID);
		const token = provider
			? getAuthCredential(await session.modelRuntime.getAuth(RADIUS_PROVIDER_ID, { minOAuthValidityMs: 5 * 60_000 }))
			: undefined;
		const result = await uploadBugReport(pending.bundle, { token, signal: pending.controller.signal });
		recordInSession(ctx, session, pending.bundle, { delivery: "upload" });
		return { kind: "uploaded", id: result.id };
	} catch (error: unknown) {
		if (pending.controller.signal.aborted) return { kind: "cancelled" };
		return { kind: "upload-failed", error: messageOf(error) };
	}
}

async function exportReport(ctx: CommandContext, pending: PendingReport): Promise<WireBugReportDeliveryResult> {
	const { bundle } = pending;
	if (pending.controller.signal.aborted) return { kind: "cancelled" };
	const archivePath = path.join(process.cwd(), bugReportArchiveFileName(bundle.metadata.id));
	try {
		await writeBugReportArchive(bundle, archivePath);
	} catch (error: unknown) {
		return { kind: "failed", error: `Failed to write bug report: ${messageOf(error)}` };
	}
	recordInSession(ctx, pending.session, bundle, { delivery: "zip", path: archivePath });
	return { kind: "zip", id: bundle.metadata.id, path: archivePath };
}

function recordInSession(
	ctx: CommandContext,
	session: AgentSession,
	bundle: BugReportBundle,
	delivery: Pick<BugReportSessionEntryData, "delivery" | "path">,
): void {
	session.sessionManager.appendCustomEntry(BUG_REPORT_CUSTOM_ENTRY_TYPE, {
		id: bundle.metadata.id,
		createdAt: bundle.metadata.createdAt,
		hint: bundle.metadata.hint,
		sessionIncluded: bundle.metadata.session.included,
		summaryIncluded: bundle.metadata.session.summaryIncluded,
		...delivery,
	} satisfies BugReportSessionEntryData);
	if (bundle.diagnostics.crashes.length > 0) clearCrashLog(crashLogPath(ctx));
}
