/**
 * The attached client's `/bug` flow: consent dialogs, optional model summary, then upload or zip
 * delivery through the session server that owns the transcript and crash log.
 */
import { randomUUID } from "node:crypto";
import type { CommandResultOf, WireBugReportContext } from "@earendil-works/pi-protocol";
import type { TUI } from "@earendil-works/pi-tui";
import type { CommandHost } from "./commands/index.ts";
import { BorderedLoader } from "./components/bordered-loader.ts";
import { editorDialog, selectDialog } from "./extension-ui.ts";
import { theme } from "./theme/theme.ts";

const DISCLAIMER =
	"This report goes to the Pi developers (Earendil) and is not shared publicly. It includes your pi version, operating system, the current model and provider configuration (without API keys), loaded extensions, settings, and provider error diagnostics from this session.";
const TRANSCRIPT_NOTE =
	"The transcript contains your messages, model output, tool calls and their results, including file contents and command output read during this session.";

export interface BugReportFlowOptions {
	tui: TUI;
	call: CommandHost["call"];
	status(message: string): void;
	error(message: string): void;
}

interface BugReportChoices {
	hint?: string;
	includeSession: boolean;
	includeSummary: boolean;
	delivery: "upload" | "zip";
}

/** Runs `/bug`: asks what to include and where to send it, then drives the server-side report operations. */
export async function reportBug(context: BugReportFlowOptions, initialHint?: string): Promise<void> {
	const reportContext = await context.call({ type: "get_bug_report_context" });
	const choices = await promptForChoices(context, reportContext, initialHint);
	if (choices === undefined) {
		context.status("Bug report cancelled");
		return;
	}
	if (choices.delivery === "upload" && reportContext.offline) {
		context.error("Uploading bug reports requires online mode. Use Export as Zip instead.");
		return;
	}

	let summary: string | undefined;
	if (choices.includeSummary) {
		const abortId = randomUUID();
		try {
			const result = await withLoader(context, `Writing summary with ${reportContext.modelName}...`, (signal) => {
				signal.addEventListener(
					"abort",
					() => {
						void context.call({ type: "abort_bug_report", abortId });
					},
					{ once: true },
				);
				return context.call(
					{
						type: "summarize_bug_report",
						abortId,
						...(choices.hint === undefined ? {} : { hint: choices.hint }),
					},
					{ timeoutMs: 0 },
				);
			});
			summary = result?.summary;
		} catch (error: unknown) {
			context.error(errorMessage(error));
			return;
		}
		if (summary === undefined || summary.length === 0) {
			context.status("Bug report cancelled");
			return;
		}
	}

	let reportId: string;
	try {
		const prepared = await context.call({
			type: "prepare_bug_report",
			...(choices.hint === undefined ? {} : { hint: choices.hint }),
			includeSession: choices.includeSession,
			includeSummary: summary !== undefined,
			...(summary === undefined ? {} : { summary }),
		});
		reportId = prepared.id;
	} catch (error: unknown) {
		context.error(errorMessage(error));
		return;
	}

	if (choices.delivery === "upload") {
		const result = await upload(context, reportId);
		if (result === undefined) return;
		if (result.kind !== "upload-failed") {
			context.status("Bug report cancelled");
			return;
		}
		const fallback = await selectDialog(
			context.tui,
			"Upload failed",
			["Export as Zip", "Cancel"],
			`${result.error}\n\nExport the report as a zip archive instead?`,
		);
		if (fallback !== "Export as Zip") {
			context.status("Bug report cancelled");
			return;
		}
	}
	await deliverZip(context, reportId);
}

async function upload(
	context: BugReportFlowOptions,
	reportId: string,
): Promise<CommandResultOf<"deliver_bug_report"> | undefined> {
	try {
		const result = await withLoader(context, "Uploading bug report...", (signal) => {
			signal.addEventListener(
				"abort",
				() => {
					void context.call({ type: "abort_bug_report", abortId: reportId });
				},
				{ once: true },
			);
			return context.call({ type: "deliver_bug_report", reportId, delivery: "upload" }, { timeoutMs: 0 });
		});
		if (result === undefined) {
			context.status("Bug report cancelled");
			return undefined;
		}
		if (result.kind === "uploaded") {
			context.status(`Bug report uploaded. Report ID: ${result.id}`);
			return undefined;
		}
		if (result.kind === "cancelled") {
			context.status("Bug report cancelled");
			return undefined;
		}
		if (result.kind === "failed") {
			context.error(result.error);
			return undefined;
		}
		return result;
	} catch (error: unknown) {
		context.error(errorMessage(error));
		return undefined;
	}
}

async function deliverZip(context: BugReportFlowOptions, reportId: string): Promise<void> {
	try {
		const result = await context.call({ type: "deliver_bug_report", reportId, delivery: "zip" });
		if (result.kind === "zip") {
			context.status(`Bug report exported to: ${result.path}\nReport ID: ${result.id}`);
		} else if (result.kind === "failed" || result.kind === "upload-failed") {
			context.error(result.error);
		} else {
			context.status("Bug report cancelled");
		}
	} catch (error: unknown) {
		context.error(errorMessage(error));
	}
}

async function promptForChoices(
	context: BugReportFlowOptions,
	reportContext: WireBugReportContext,
	initialHint: string | undefined,
): Promise<BugReportChoices | undefined> {
	const hint = await editorDialog(
		context.tui,
		"Report a bug",
		initialHint,
		`${DISCLAIMER}\n\nWhat went wrong? (optional)`,
	);
	if (hint === undefined) return undefined;
	const transcript = await selectDialog(
		context.tui,
		"Include the session transcript?",
		["Yes, include the transcript", "No"],
		TRANSCRIPT_NOTE,
	);
	if (transcript === undefined) return undefined;
	const includeSession = transcript !== "No";
	let includeSummary = false;
	if (!includeSession) {
		const choice = await selectDialog(
			context.tui,
			`Attach a summary written by ${reportContext.modelName} instead?`,
			["Yes, generate a summary", "No"],
			`The transcript is sent to ${reportContext.modelProvider ?? "your provider"} with your credentials and tokens. Only the generated summary is attached; the transcript stays on your machine.`,
		);
		if (choice === undefined) return undefined;
		includeSummary = choice !== "No";
	}
	const description = hint.trim();
	const delivery = await selectDialog(
		context.tui,
		"Bug report",
		["Upload Report", "Export as Zip", "Cancel"],
		`Description: ${description || "none"}\nTranscript: ${includeSession ? "included" : "not included"}\nSummary: ${includeSummary ? `written by ${reportContext.modelName}` : "none"}\n\nUpload sends the report to ${reportContext.gatewayHost}. Export writes a zip archive to the current directory instead.`,
	);
	if (delivery === undefined || delivery === "Cancel") return undefined;
	return {
		...(description.length === 0 ? {} : { hint: description }),
		includeSession,
		includeSummary,
		delivery: delivery === "Upload Report" ? "upload" : "zip",
	};
}

async function withLoader<T>(
	context: BugReportFlowOptions,
	message: string,
	task: (signal: AbortSignal) => Promise<T>,
): Promise<T | undefined> {
	const loader = new BorderedLoader(context.tui, theme, message, { cancellable: true });
	const handle = context.tui.showOverlay(loader, {
		anchor: "center",
		width: "100%",
		maxHeight: "100%",
	});
	context.tui.requestRender();
	try {
		return await task(loader.signal);
	} finally {
		handle.hide();
		loader.dispose();
		context.tui.requestRender();
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
