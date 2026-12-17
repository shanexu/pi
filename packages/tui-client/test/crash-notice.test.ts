/**
 * User-facing crash and resume text matches the interactive mode, and terminal-loss detection
 * recognizes only errors that mean the terminal is gone.
 */
import type { StartupResourceItem } from "@earendil-works/pi-protocol";
import { describe, expect, it } from "vitest";
import {
	crashExtensionSources,
	formatCrashReportInstructions,
	formatCrashStartupNotice,
	formatResumeCommand,
	isDeadTerminalError,
} from "../src/crash-notice.ts";

describe("crash notices", () => {
	it("describes a crash and a lost terminal", () => {
		expect(
			formatCrashStartupNotice(
				{ kind: "uncaught_exception", message: "boom", timestamp: "2026-01-01T00:00:00.000Z" },
				"pi",
			),
		).toContain("pi crashed on ");
		expect(
			formatCrashStartupNotice(
				{ kind: "terminal_lost", message: "EPIPE", timestamp: "2026-01-01T00:00:00.000Z" },
				"pi",
			),
		).toContain("because its terminal went away (EPIPE). Use /resume to continue that session.");
	});

	it("prints resume and bug report instructions", () => {
		expect(formatCrashReportInstructions("/tmp/s.jsonl", "pi")).toBe(
			"To report this crash: run `pi -r` to resume the session, then run /bug. The crash details are attached automatically.",
		);
		expect(formatCrashReportInstructions(undefined, "pi")).toBe(
			"To report this crash: start pi and run /bug. The crash details are attached automatically.",
		);
	});

	it("quotes a resume command only when the session id needs it", () => {
		expect(formatResumeCommand({ id: "session-1" })).toBe("pi --session session-1");
		expect(formatResumeCommand({ id: "needs quoting" })).toBe("pi --session 'needs quoting'");
		expect(formatResumeCommand({ id: "" })).toBeUndefined();
		expect(formatResumeCommand({ id: "", file: "/tmp/session.jsonl" })).toBe("pi --session /tmp/session.jsonl");
	});

	it("keeps only extension sources with resolved paths and base directories", () => {
		const items: StartupResourceItem[] = [
			{
				name: "pkg",
				path: "/ext/index.ts",
				source: "npm:pkg",
				origin: "package",
				baseDir: "/ext",
				resolvedPath: "/ext/index.ts",
			},
			{ name: "local", path: "/local.ts" },
		];
		expect(crashExtensionSources(items)).toEqual([
			{
				path: "/ext/index.ts",
				resolvedPath: "/ext/index.ts",
				sourceInfo: { origin: "package", source: "npm:pkg", baseDir: "/ext" },
			},
		]);
	});

	it("recognizes dead-terminal stream errors only", () => {
		expect(isDeadTerminalError({ code: "EPIPE" })).toBe(true);
		expect(isDeadTerminalError({ code: "ENOENT" })).toBe(false);
		expect(isDeadTerminalError("EPIPE")).toBe(false);
	});
});
