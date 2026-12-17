/**
 * Crash log helpers for coding-agent, bound to its agent directory and version. The file format and
 * stack matching live in `@earendil-works/pi-tui-client/crash-log` so the attached client shares them.
 */
import {
	clearCrashLog as clearSharedCrash,
	crashLogPath,
	findExtensionStackMatches,
	readCrashLog as readSharedCrashLog,
	recordCrash as recordSharedCrash,
	takeUnnotifiedCrash as takeSharedCrash,
} from "@earendil-works/pi-tui-client/crash-log";
import { getAgentDir, VERSION } from "../config.ts";

export type { CrashRecord } from "@earendil-works/pi-tui-client/crash-log";
export { findExtensionStackMatches };

/** Path of the crash log in this process's agent directory. */
export function getCrashLogPath(): string {
	return crashLogPath(getAgentDir());
}

function defaultCrashLogPath(): string {
	return getCrashLogPath();
}

export function readCrashLog(path = defaultCrashLogPath()) {
	return readSharedCrashLog(path);
}

/** Best-effort persistence for callers that are already crashing. */
export function recordCrash(
	crash: {
		kind: "uncaught_exception" | "fatal_error" | "terminal_lost";
		error: unknown;
		sessionFile?: string;
		cwd: string;
	},
	path = defaultCrashLogPath(),
) {
	return recordSharedCrash({ ...crash, version: VERSION }, path);
}

/** Return the newest recent crash, marking pending records as announced. */
export function takeUnnotifiedCrash(path = defaultCrashLogPath(), now = Date.now()) {
	return takeSharedCrash(path, now);
}

export function clearCrashLog(path = defaultCrashLogPath()): void {
	clearSharedCrash(path);
}
