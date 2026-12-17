/**
 * User-facing text and terminal-loss detection for crashes, matching the interactive mode so an
 * attached client prints the same notices, extension hints, and resume instructions.
 */
import type { StartupCrash, StartupResourceItem } from "@earendil-works/pi-protocol";
import type { CrashExtensionSource } from "./crash-log.ts";

const DEAD_TERMINAL_ERROR_CODES = new Set(["EIO", "EPIPE", "ENOTCONN", "ENOTTY"]);

/** True when a stream error means the terminal the client draws on is gone. */
export function isDeadTerminalError(error: unknown): boolean {
	if (typeof error !== "object" || error === null) return false;
	const code = (error as { code?: unknown }).code;
	return typeof code === "string" && DEAD_TERMINAL_ERROR_CODES.has(code);
}

/** The notice shown on the next start after a crash or a lost terminal. */
export function formatCrashStartupNotice(crash: StartupCrash, appName: string): string {
	const when = new Date(crash.timestamp).toLocaleString();
	if (crash.kind === "terminal_lost") {
		return `${appName} exited on ${when} because its terminal went away (${crash.message}). Use /resume to continue that session.`;
	}
	return `${appName} crashed on ${when} (${crash.message}). Run /bug to report it; the crash details are attached automatically.`;
}

/** Instructions printed on an uncaught error, before the process exits. */
export function formatCrashReportInstructions(sessionFile: string | undefined, appName: string): string {
	const resume = sessionFile ? `run \`${appName} -r\` to resume the session, then` : `start ${appName} and`;
	return `To report this crash: ${resume} run /bug. The crash details are attached automatically.`;
}

/** The command printed on normal exit so the user can resume this session. */
export function formatResumeCommand(session: { id: string; file?: string }): string | undefined {
	const target = session.id.length > 0 ? session.id : session.file;
	if (target === undefined || target.length === 0) return undefined;
	return `pi --session ${quoteIfNeeded(target)}`;
}

/** Loaded extensions reduced to the fields crash stack matching needs. */
export function crashExtensionSources(items: readonly StartupResourceItem[]): CrashExtensionSource[] {
	const sources: CrashExtensionSource[] = [];
	for (const item of items) {
		if (item.resolvedPath === undefined || item.origin === undefined) continue;
		if (item.source === undefined) continue;
		sources.push({
			path: item.path,
			resolvedPath: item.resolvedPath,
			sourceInfo: {
				origin: item.origin,
				source: item.source,
				...(item.baseDir === undefined ? {} : { baseDir: item.baseDir }),
			},
		});
	}
	return sources;
}

function quoteIfNeeded(value: string): string {
	if (value.length > 0 && !/[^a-zA-Z0-9_\-./~:@]/.test(value)) {
		return value;
	}
	return `'${value.replace(/'/g, `'\\''`)}'`;
}
