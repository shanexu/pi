/**
 * `pi attach` parses its socket or session id, and plain `pi` picks the attached client unless the legacy
 * interactive flag is set.
 */
import { describe, expect, test, vi } from "vitest";
import { parseArgs, printHelp } from "../../src/cli/args.ts";
import { shouldUseAttachedClient } from "../../src/cli/attach-mode.ts";

describe("attach subcommand", () => {
	test("takes a socket path", () => {
		const parsed = parseArgs(["attach", "--socket", "/tmp/pi.sock"]);
		expect(parsed.subcommand).toBe("attach");
		expect(parsed.socketPath).toBe("/tmp/pi.sock");
		expect(parsed.diagnostics).toEqual([]);
	});

	test("takes a session id as its only positional", () => {
		const parsed = parseArgs(["attach", "01a2b3c4"]);
		expect(parsed.subcommand).toBe("attach");
		expect(parsed.attachSessionId).toBe("01a2b3c4");
		expect(parsed.messages).toEqual([]);
	});

	test("an attach without a socket or session id says what is missing", () => {
		const parsed = parseArgs(["attach"]);
		expect(parsed.subcommand).toBe("attach");
		expect(parsed.diagnostics).toContainEqual({
			type: "error",
			message: "attach needs a session id or --socket <path>",
		});
	});

	test("only the first argument turns into the subcommand", () => {
		expect(parseArgs(["hello", "attach"]).subcommand).toBeUndefined();
		expect(parseArgs(["hello", "attach"]).messages).toEqual(["hello", "attach"]);
	});

	test("the help text lists both subcommands", () => {
		const printed: string[] = [];
		const spy = vi.spyOn(console, "log").mockImplementation((line: unknown) => {
			printed.push(String(line));
		});
		printHelp();
		spy.mockRestore();
		const help = printed.join("\n");
		expect(help).toContain("serve");
		expect(help).toContain("attach");
	});
});

describe("default launcher", () => {
	test("plain pi uses the attached client", () => {
		expect(shouldUseAttachedClient({ env: {} })).toBe(true);
	});

	test("the legacy flag keeps the in-process interactive mode", () => {
		expect(shouldUseAttachedClient({ env: { EXPERIMENTAL_LEGACY_INTERACTIVE: "1" } })).toBe(false);
	});

	test("an explicit TUI mode stays in-process until the client supports it", () => {
		expect(shouldUseAttachedClient({ env: {}, tuiMode: "fullscreen" })).toBe(false);
	});

	test("the startup benchmark stays in-process because it measures interactive mode", () => {
		expect(shouldUseAttachedClient({ env: {}, startupBenchmark: true })).toBe(false);
	});
});
