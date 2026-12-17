/**
 * The command layer: parsing, dispatch to protocol calls, and the routes that must never reach the model.
 */

import type { Command, CommandFor, CommandResultOf, CommandType } from "@earendil-works/pi-protocol";
import { describe, expect, it } from "vitest";
import { CLIENT_SLASH_COMMANDS, type CommandHost, executeCommand, parseCommandInput } from "../src/commands/index.ts";

interface FakeHost extends CommandHost {
	calls: Command[];
	sent: Command[];
	copied: string[];
	detached: boolean;
	confirmed: boolean;
	confirmCalls: Array<{ title: string; message: string }>;
	modelSearches: Array<string | undefined>;
	opened: string[];
	authActions: string[];
	bugReports: Array<string | undefined>;
}

/** A host that records what the command layer asked for and answers from `data`. */
function fakeHost(data: Record<string, unknown> = {}, commands: string[] = []): FakeHost {
	const calls: Command[] = [];
	const sent: Command[] = [];
	const host: FakeHost = {
		calls,
		sent,
		copied: [],
		detached: false,
		confirmed: true,
		confirmCalls: [],
		modelSearches: [],
		opened: [],
		authActions: [],
		bugReports: [],
		call: async <K extends CommandType>(command: CommandFor<K>) => {
			calls.push(command);
			if (data[command.type] === "fail") {
				throw new Error("the session said no");
			}
			// The fixture stores one payload per command type; the host contract carries its type on the call.
			return data[command.type] as CommandResultOf<K>;
		},
		send: (command) => {
			sent.push(command);
		},
		sessionCommands: () => new Set(commands),
		copyText: async (text) => {
			host.copied.push(text);
			return true;
		},
		confirm: async (title, message) => {
			host.confirmCalls.push({ title, message });
			return host.confirmed;
		},
		selectModel: async (initialSearch) => {
			host.modelSearches.push(initialSearch);
			return undefined;
		},
		selectThinkingLevel: async () => {
			host.opened.push("thinking");
			return undefined;
		},
		selectScopedModels: async () => {
			host.opened.push("scoped-models");
			return undefined;
		},
		selectTheme: async () => {
			host.opened.push("theme");
			return undefined;
		},
		selectSettings: async () => {
			host.opened.push("settings");
			return undefined;
		},
		selectTrust: async () => {
			host.opened.push("trust");
			return undefined;
		},
		selectSession: async () => {
			host.opened.push("session");
			return "Resumed session";
		},
		selectFork: async () => {
			host.opened.push("fork");
			return "Forked to new session";
		},
		selectTree: async () => {
			host.opened.push("tree");
			return undefined;
		},
		login: async (providerRef) => {
			host.authActions.push(providerRef === undefined ? "login" : `login:${providerRef}`);
		},
		logout: async () => {
			host.authActions.push("logout");
		},
		bugReport: async (hint) => {
			host.bugReports.push(hint);
		},
		detach: () => {
			host.detached = true;
		},
	};
	return host;
}

describe("parseCommandInput", () => {
	it("splits a slash command and its arguments", () => {
		expect(parseCommandInput("/model mify/deepseek-flash")).toEqual({
			kind: "slash",
			name: "model",
			args: "mify/deepseek-flash",
		});
	});

	it("keeps plain text as a prompt", () => {
		expect(parseCommandInput("hello /model")).toEqual({ kind: "prompt", text: "hello /model" });
	});

	it("reads both bash forms", () => {
		expect(parseCommandInput("!ls -la")).toEqual({ kind: "bash", command: "ls -la", excludesContext: false });
		expect(parseCommandInput("!!ls -la")).toEqual({ kind: "bash", command: "ls -la", excludesContext: true });
	});

	it("treats blank input as empty", () => {
		expect(parseCommandInput("   ")).toEqual({ kind: "empty" });
	});
});

describe("executeCommand", () => {
	it("sends plain text as a prompt", async () => {
		const host = fakeHost();
		await expect(executeCommand(parseCommandInput("hi"), host)).resolves.toEqual({ kind: "prompt", text: "hi" });
	});

	it("lists supported commands and names the rest", async () => {
		const outcome = await executeCommand(parseCommandInput("/help"), fakeHost());
		expect(outcome.kind).toBe("handled");
		const text = outcome.kind === "handled" ? (outcome.text ?? "") : "";
		expect(text).toContain("/model");
		expect(text).toContain("Not in the attached client yet: /share");
	});

	it("runs /bug through the host", async () => {
		const host = fakeHost();
		await expect(executeCommand(parseCommandInput("/bug"), host)).resolves.toEqual({ kind: "handled" });
		await expect(executeCommand(parseCommandInput("/bug editor froze"), host)).resolves.toEqual({
			kind: "handled",
		});
		expect(host.bugReports).toEqual([undefined, "editor froze"]);
	});

	it("renders an unsupported built-in instead of prompting", async () => {
		const host = fakeHost({}, ["share"]);
		const outcome = await executeCommand(parseCommandInput("/share"), host);
		expect(outcome.kind).toBe("handled");
		expect(outcome.kind === "handled" ? outcome.text : "").toMatch(/not supported/);
	});

	it("runs /login and /logout through the host", async () => {
		const host = fakeHost();
		await expect(executeCommand(parseCommandInput("/login"), host)).resolves.toEqual({ kind: "handled" });
		await expect(executeCommand(parseCommandInput("/login mify"), host)).resolves.toEqual({ kind: "handled" });
		await expect(executeCommand(parseCommandInput("/logout"), host)).resolves.toEqual({ kind: "handled" });
		expect(host.authActions).toEqual(["login", "login:mify", "logout"]);
	});

	it("renders an unknown command instead of prompting", async () => {
		const outcome = await executeCommand(parseCommandInput("/nope"), fakeHost());
		expect(outcome.kind === "handled");
		expect(outcome.kind === "handled" ? outcome.text : "").toContain("Unknown command /nope");
	});

	it("passes a session command through as a prompt", async () => {
		const outcome = await executeCommand(parseCommandInput("/skill:pdf out.pdf"), fakeHost({}, ["skill:pdf"]));
		expect(outcome).toEqual({ kind: "prompt", text: "/skill:pdf out.pdf" });
	});

	it("rejects an unknown thinking level", async () => {
		const host = fakeHost({ get_available_thinking_levels: { levels: ["off", "high"] } });
		const outcome = await executeCommand(parseCommandInput("/thinking turbo"), host);
		expect(outcome.kind === "handled" ? outcome.text : "").toContain("Unknown thinking level turbo");
		expect(host.sent).toHaveLength(0);
	});

	it("sets a known thinking level", async () => {
		const host = fakeHost({ get_available_thinking_levels: { levels: ["off", "high"] } });
		await executeCommand(parseCommandInput("/thinking high"), host);
		expect(host.sent).toEqual([{ type: "set_thinking_level", level: "high" }]);
	});

	it("compacts with custom instructions", async () => {
		const host = fakeHost({ compact: {} });
		await executeCommand(parseCommandInput("/compact keep the API notes"), host);
		expect(host.calls.at(-1)).toEqual({ type: "compact", customInstructions: "keep the API notes" });
	});

	it("runs bash through the session", async () => {
		const host = fakeHost();
		await executeCommand(parseCommandInput("!!ls"), host);
		expect(host.sent).toEqual([{ type: "bash", command: "ls", excludeFromContext: true }]);
	});

	it("copies the last agent message", async () => {
		const host = fakeHost({ get_last_assistant_text: { text: "pong" } });
		const outcome = await executeCommand(parseCommandInput("/copy"), host);
		expect(host.copied).toEqual(["pong"]);
		expect(outcome.kind === "handled" ? outcome.text : "").toBe("Copied.");
	});

	it("reports a failed call without throwing", async () => {
		const host = fakeHost({ get_state: "fail" });
		const outcome = await executeCommand(parseCommandInput("/session"), host);
		expect(outcome.kind === "handled" ? outcome.text : "").toBe("Error: the session said no");
	});

	it("reloads through the session and re-applies client-local state", async () => {
		const host = fakeHost({ reload: undefined });
		let reapplied = 0;
		host.afterReload = () => {
			reapplied += 1;
		};
		const outcome = await executeCommand(parseCommandInput("/reload"), host);
		expect(host.calls.at(-1)).toEqual({ type: "reload" });
		expect(reapplied).toBe(1);
		expect(outcome.kind === "handled" ? outcome.text : "").toContain("Reloaded keybindings");
	});

	it("prints the changelog any entry", async () => {
		const host = fakeHost({ get_changelog: { markdown: "## 0.1.0\n- first" } });
		const outcome = await executeCommand(parseCommandInput("/changelog"), host);
		expect(outcome.kind === "handled" ? outcome.text : "").toBe("## 0.1.0\n- first");
	});

	it("lists keyboard shortcuts", async () => {
		const outcome = await executeCommand(parseCommandInput("/hotkeys"), fakeHost());
		expect(outcome.kind === "handled" ? outcome.text : "").toContain("Keyboard Shortcuts");
	});

	it("starts a new session and reports it", async () => {
		const host = fakeHost({ new_session: { cancelled: false } });
		const outcome = await executeCommand(parseCommandInput("/new"), host);
		expect(host.calls.at(-1)).toEqual({ type: "new_session" });
		expect(outcome.kind === "handled" ? outcome.text : "").toBe("New session started.");
	});

	it("stays quiet when a new session was cancelled", async () => {
		const host = fakeHost({ new_session: { cancelled: true } });
		const outcome = await executeCommand(parseCommandInput("/new"), host);
		expect(outcome).toEqual({ kind: "handled" });
	});

	it("clones the current position", async () => {
		const host = fakeHost({ clone: { cancelled: false } });
		const outcome = await executeCommand(parseCommandInput("/clone"), host);
		expect(host.calls.at(-1)).toEqual({ type: "clone" });
		expect(outcome.kind === "handled" ? outcome.text : "").toBe("Cloned to new session");
	});

	it("asks before importing a session and honors the answer", async () => {
		const host = fakeHost({ import_session: { cancelled: false } });
		host.confirmed = false;
		let outcome = await executeCommand(parseCommandInput("/import /tmp/a.jsonl"), host);
		expect(host.confirmCalls).toHaveLength(1);
		expect(outcome.kind === "handled" ? outcome.text : "").toBe("Import cancelled");
		expect(host.calls).toHaveLength(0);

		host.confirmed = true;
		outcome = await executeCommand(parseCommandInput("/import /tmp/a.jsonl"), host);
		expect(host.calls.at(-1)).toEqual({ type: "import_session", path: "/tmp/a.jsonl" });
		expect(outcome.kind === "handled" ? outcome.text : "").toBe("Session imported from: /tmp/a.jsonl");
	});

	it("opens the model selector without a search argument", async () => {
		const host = fakeHost();
		const outcome = await executeCommand(parseCommandInput("/model"), host);
		expect(host.modelSearches).toEqual([undefined]);
		expect(outcome.kind === "handled" ? outcome.text : "").toBeUndefined();
	});

	it("passes a model search argument to the selector", async () => {
		const host = fakeHost();
		await executeCommand(parseCommandInput("/model zzz"), host);
		expect(host.modelSearches).toEqual(["zzz"]);
	});

	it("opens the thinking selector without an argument", async () => {
		const host = fakeHost({ get_available_thinking_levels: { levels: ["off", "high"] } });
		await executeCommand(parseCommandInput("/thinking"), host);
		expect(host.opened).toEqual(["thinking"]);
	});

	it("opens the scoped models and theme selectors", async () => {
		const host = fakeHost();
		await executeCommand(parseCommandInput("/scoped-models"), host);
		await executeCommand(parseCommandInput("/theme"), host);
		expect(host.opened).toEqual(["scoped-models", "theme"]);
	});

	it("opens the session and fork selectors and returns their status lines", async () => {
		const host = fakeHost();
		await expect(executeCommand(parseCommandInput("/resume"), host)).resolves.toEqual({
			kind: "handled",
			text: "Resumed session",
		});
		await expect(executeCommand(parseCommandInput("/fork"), host)).resolves.toEqual({
			kind: "handled",
			text: "Forked to new session",
		});
		expect(host.opened).toEqual(["session", "fork"]);
	});

	it("reports session status from the session statistics", async () => {
		const host = fakeHost({
			get_session_stats: {
				totalMessages: 3,
				tokens: { input: 10, output: 20, cacheRead: 30, cacheWrite: 40 },
				cost: 0,
			},
		});
		const outcome = await executeCommand(parseCommandInput("/status"), host);
		expect(outcome.kind === "handled" ? outcome.text : "").toBe(
			"Messages: 3\nTokens: in 10, out 20, cache read 30, cache write 40\nCost: $0.00",
		);
	});

	it("reports the current session identity and statistics", async () => {
		const host = fakeHost({
			get_state: {
				sessionName: "demo",
				sessionId: "s1",
				model: { provider: "p", id: "m" },
				thinkingLevel: "high",
				sessionFile: "/work/s1.jsonl",
			},
			get_session_stats: {
				sessionId: "s1",
				sessionFile: "/work/s1.jsonl",
				userMessages: 1,
				assistantMessages: 1,
				toolCalls: 2,
				toolResults: 2,
				totalMessages: 2,
				entryCount: 4,
				leafId: "e4",
				tokens: { input: 10, output: 20, cacheRead: 30, cacheWrite: 40, total: 100 },
				cost: 0.125,
				latestCacheHitRate: 30,
				cacheWarmingMode: "streaming",
				cacheWarmingStatus: "Active",
				cacheWaste: { missedTokens: 25_000, missCount: 2, missedCost: 0.15 },
				usageBreakdown: [
					{ key: "p/m", cost: 0.125, tokens: 100 },
					{ key: "Tools/summaries", cost: 0.05, tokens: 20 },
				],
			},
		});
		const outcome = await executeCommand(parseCommandInput("/session"), host);
		expect(outcome.kind === "handled" ? outcome.text : "").toBe(
			[
				"Session: demo (s1)",
				"Model: p/m",
				"Thinking: high",
				"File: /work/s1.jsonl",
				"Entries: 4 (leaf e4)",
				"Messages: 2 total (1 user, 1 assistant)",
				"Tools: 2 calls, 2 results",
				"Tokens: 80 in (30 cached, 50 uncached), 20 out, 100 total",
				"Cache hit rate: 30.0%",
				"Cache warming: streaming; Active",
				"Cost: $0.125; 25,000 tokens re-billed ($0.150, 2 misses)",
				"  p/m: $0.125 (100 tokens)",
				"  Tools/summaries: $0.050 (20 tokens)",
			].join("\n"),
		);
	});

	it("names the session through set_session_name", async () => {
		const host = fakeHost({ set_session_name: undefined });
		const outcome = await executeCommand(parseCommandInput("/name demo run"), host);
		expect(host.calls.at(-1)).toEqual({ type: "set_session_name", name: "demo run" });
		expect(outcome.kind === "handled" ? outcome.text : "").toBe("Session name: demo run");
	});

	it("explains /name usage when no name is given", async () => {
		const host = fakeHost();
		const outcome = await executeCommand(parseCommandInput("/name"), host);
		expect(outcome.kind === "handled" ? outcome.text : "").toBe("Usage: /name <name>");
		expect(host.calls).toHaveLength(0);
	});

	it("exports the session and reports the output path", async () => {
		const host = fakeHost({ export_html: { path: "/tmp/out.html" } });
		const outcome = await executeCommand(parseCommandInput("/export"), host);
		expect(host.calls.at(-1)).toEqual({ type: "export_html" });
		expect(outcome.kind === "handled" ? outcome.text : "").toBe("Exported: /tmp/out.html");

		const explicit = await executeCommand(parseCommandInput("/export /tmp/x.html"), host);
		expect(host.calls.at(-1)).toEqual({ type: "export_html", outputPath: "/tmp/x.html" });
		expect(explicit.kind).toBe("handled");
	});

	it("opens the trust selector on /trust", async () => {
		const host = fakeHost();
		const outcome = await executeCommand(parseCommandInput("/trust"), host);
		expect(host.opened).toEqual(["trust"]);
		expect(outcome).toEqual({ kind: "handled" });
	});

	it("opens the session tree on /tree", async () => {
		const host = fakeHost();
		const outcome = await executeCommand(parseCommandInput("/tree"), host);
		expect(host.opened).toEqual(["tree"]);
		expect(outcome).toEqual({ kind: "handled" });
	});

	it("detaches on /quit", async () => {
		const host = fakeHost();
		await expect(executeCommand(parseCommandInput("/quit"), host)).resolves.toEqual({ kind: "detach" });
		expect(host.detached).toBe(true);
	});
});

describe("CLIENT_SLASH_COMMANDS", () => {
	it("marks every command that dispatch handles as supported", () => {
		const supported = new Set(CLIENT_SLASH_COMMANDS.filter((command) => command.supported).map((c) => c.name));
		expect([...supported].sort()).toEqual(
			[
				"bug",
				"changelog",
				"clone",
				"compact",
				"copy",
				"export",
				"fork",
				"help",
				"hotkeys",
				"import",
				"login",
				"logout",
				"model",
				"name",
				"new",
				"quit",
				"reload",
				"resume",
				"scoped-models",
				"session",
				"settings",
				"status",
				"theme",
				"thinking",
				"tree",
				"trust",
			].sort(),
		);
	});
});
