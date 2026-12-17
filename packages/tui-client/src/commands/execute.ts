/**
 * Runs one parsed editor submission: built-in commands through the protocol, session commands through a
 * prompt, and everything else as a rendered error or a plain prompt.
 */
import { CLIENT_SLASH_COMMANDS } from "./builtin.ts";
import type { CommandHost } from "./host.ts";
import { hotkeysText } from "./hotkeys.ts";
import type { ParsedInput } from "./parse.ts";

export type CommandOutcome = { kind: "handled"; text?: string } | { kind: "prompt"; text: string } | { kind: "detach" };

export async function executeCommand(input: ParsedInput, host: CommandHost): Promise<CommandOutcome> {
	switch (input.kind) {
		case "empty":
			return { kind: "handled" };
		case "prompt":
			return { kind: "prompt", text: input.text };
		case "bash":
			host.send({
				type: "bash",
				command: input.command,
				...(input.excludesContext ? { excludeFromContext: true } : {}),
			});
			return { kind: "handled" };
		case "slash":
			return runSlashCommand(input.name, input.args, host);
	}
}

async function runSlashCommand(name: string, args: string, host: CommandHost): Promise<CommandOutcome> {
	const builtin = CLIENT_SLASH_COMMANDS.find((command) => command.name === name);
	if (builtin !== undefined && !builtin.supported) {
		return {
			kind: "handled",
			text: `/${name} is not supported by the attached client yet. Run EXPERIMENTAL_LEGACY_INTERACTIVE=1 pi for the full interactive mode.`,
		};
	}
	try {
		switch (name) {
			case "help":
				return { kind: "handled", text: helpText() };
			case "model": {
				const text = await host.selectModel(args.length > 0 ? args : undefined);
				return text === undefined ? { kind: "handled" } : { kind: "handled", text };
			}
			case "thinking":
				return await runThinkingCommand(args, host);
			case "scoped-models": {
				const text = await host.selectScopedModels();
				return text === undefined ? { kind: "handled" } : { kind: "handled", text };
			}
			case "theme": {
				const text = await host.selectTheme();
				return text === undefined ? { kind: "handled" } : { kind: "handled", text };
			}
			case "settings": {
				const text = await host.selectSettings();
				return text === undefined ? { kind: "handled" } : { kind: "handled", text };
			}
			case "trust": {
				const text = await host.selectTrust();
				return text === undefined ? { kind: "handled" } : { kind: "handled", text };
			}
			case "compact":
				return await runCompactCommand(args, host);
			case "new": {
				const result = await host.call({ type: "new_session" });
				return result.cancelled ? { kind: "handled" } : { kind: "handled", text: "New session started." };
			}
			case "name":
				return await runNameCommand(args, host);
			case "session":
				return await runSessionCommand(host);
			case "status":
				return await runStatusCommand(host);
			case "export":
				return await runExportCommand(args, host);
			case "copy":
				return await runCopyCommand(host);
			case "reload":
				return await runReloadCommand(host);
			case "changelog":
				return await runChangelogCommand(host);
			case "hotkeys":
				return { kind: "handled", text: hotkeysText() };
			case "clone":
				return await runCloneCommand(host);
			case "fork": {
				const text = await host.selectFork();
				return text === undefined ? { kind: "handled" } : { kind: "handled", text };
			}
			case "resume": {
				const text = await host.selectSession();
				return text === undefined ? { kind: "handled" } : { kind: "handled", text };
			}
			case "import":
				return await runImportCommand(args, host);
			case "tree": {
				const text = await host.selectTree();
				return text === undefined ? { kind: "handled" } : { kind: "handled", text };
			}
			case "bug":
				await host.bugReport(args.length > 0 ? args : undefined);
				return { kind: "handled" };
			case "login":
				await host.login(args.length > 0 ? args : undefined);
				return { kind: "handled" };
			case "logout":
				await host.logout();
				return { kind: "handled" };
			case "quit":
				host.detach();
				return { kind: "detach" };
		}
	} catch (error) {
		return { kind: "handled", text: `Error: ${error instanceof Error ? error.message : String(error)}` };
	}
	if (host.sessionCommands().has(name)) {
		return { kind: "prompt", text: args.length === 0 ? `/${name}` : `/${name} ${args}` };
	}
	return { kind: "handled", text: `Unknown command /${name}. Use /help.` };
}

function helpText(): string {
	const lines = ["Commands:", ""];
	for (const command of CLIENT_SLASH_COMMANDS) {
		if (!command.supported) {
			continue;
		}
		const hint = command.argumentHint === undefined ? "" : ` ${command.argumentHint}`;
		lines.push(`  /${command.name}${hint} — ${command.description}`);
	}
	const unsupported = CLIENT_SLASH_COMMANDS.filter((command) => !command.supported).map((c) => `/${c.name}`);
	lines.push("", `Not in the attached client yet: ${unsupported.join(", ")}`);
	return lines.join("\n");
}

async function runThinkingCommand(args: string, host: CommandHost): Promise<CommandOutcome> {
	const { levels } = await host.call({ type: "get_available_thinking_levels" });
	if (args.length === 0) {
		const text = await host.selectThinkingLevel();
		return text === undefined ? { kind: "handled" } : { kind: "handled", text };
	}
	const normalized = args.trim().toLowerCase();
	const match = levels.find((level) => level.toLowerCase() === normalized);
	if (match === undefined) {
		return { kind: "handled", text: `Unknown thinking level ${args}. Available: ${levels.join(", ")}` };
	}
	host.send({ type: "set_thinking_level", level: match });
	return { kind: "handled", text: `Thinking: ${match}` };
}

async function runCompactCommand(args: string, host: CommandHost): Promise<CommandOutcome> {
	await host.call(args.length === 0 ? { type: "compact" } : { type: "compact", customInstructions: args });
	return { kind: "handled", text: "Compaction started." };
}

async function runNameCommand(args: string, host: CommandHost): Promise<CommandOutcome> {
	if (args.length === 0) {
		return { kind: "handled", text: "Usage: /name <name>" };
	}
	await host.call({ type: "set_session_name", name: args });
	return { kind: "handled", text: `Session name: ${args}` };
}

async function runSessionCommand(host: CommandHost): Promise<CommandOutcome> {
	const [state, stats] = await Promise.all([
		host.call({ type: "get_state" }),
		host.call({ type: "get_session_stats" }),
	]);
	const model = state.model === undefined ? "(none)" : `${state.model.provider}/${state.model.id}`;
	const lines = [
		`Session: ${stats.sessionName ?? state.sessionName ?? "(unnamed)"} (${state.sessionId})`,
		`Model: ${model}`,
		`Thinking: ${state.thinkingLevel}`,
	];
	if (state.sessionFile !== undefined) {
		lines.push(`File: ${state.sessionFile}`);
	}
	if (stats.entryCount !== undefined) {
		lines.push(
			`Entries: ${stats.entryCount}${stats.leafId ? ` (leaf ${stats.leafId})` : ""}`,
			`Messages: ${stats.totalMessages} total (${stats.userMessages} user, ${stats.assistantMessages} assistant)`,
			`Tools: ${stats.toolCalls} calls, ${stats.toolResults} results`,
		);
	}
	const promptTokens = stats.tokens.input + stats.tokens.cacheRead + stats.tokens.cacheWrite;
	lines.push(
		`Tokens: ${promptTokens.toLocaleString()} in (${stats.tokens.cacheRead.toLocaleString()} cached, ${(stats.tokens.input + stats.tokens.cacheWrite).toLocaleString()} uncached), ${stats.tokens.output.toLocaleString()} out, ${stats.tokens.total.toLocaleString()} total`,
	);
	if (stats.latestCacheHitRate !== undefined) {
		lines.push(`Cache hit rate: ${stats.latestCacheHitRate.toFixed(1)}%`);
	}
	if (stats.cacheWarmingMode !== undefined || stats.cacheWarmingStatus !== undefined) {
		lines.push(`Cache warming: ${stats.cacheWarmingMode ?? "unknown"}; ${stats.cacheWarmingStatus ?? "Inactive"}`);
	}
	const cost = stats.cacheWaste;
	const costLine =
		stats.cost > 0 || (cost !== undefined && cost.missedTokens > 0)
			? `Cost: $${stats.cost.toFixed(3)}${cost && cost.missedTokens > 0 ? `; ${cost.missedTokens.toLocaleString()} tokens re-billed ($${cost.missedCost.toFixed(3)}, ${cost.missCount} ${cost.missCount === 1 ? "miss" : "misses"})` : ""}`
			: undefined;
	if (costLine !== undefined) lines.push(costLine);
	if (stats.usageBreakdown !== undefined && stats.usageBreakdown.length > 1) {
		for (const entry of stats.usageBreakdown) {
			lines.push(`  ${entry.key}: $${entry.cost.toFixed(3)} (${entry.tokens.toLocaleString()} tokens)`);
		}
	}
	return { kind: "handled", text: lines.join("\n") };
}

async function runStatusCommand(host: CommandHost): Promise<CommandOutcome> {
	const stats = await host.call({ type: "get_session_stats" });
	const { tokens } = stats;
	const cost = stats.cost === 0 ? "$0.00" : `$${stats.cost.toFixed(4)}`;
	return {
		kind: "handled",
		text: [
			`Messages: ${stats.totalMessages}`,
			`Tokens: in ${tokens.input}, out ${tokens.output}, cache read ${tokens.cacheRead}, cache write ${tokens.cacheWrite}`,
			`Cost: ${cost}`,
		].join("\n"),
	};
}

async function runExportCommand(args: string, host: CommandHost): Promise<CommandOutcome> {
	const { path } = await host.call(
		args.length === 0 ? { type: "export_html" } : { type: "export_html", outputPath: args },
	);
	return { kind: "handled", text: `Exported: ${path}` };
}

async function runCopyCommand(host: CommandHost): Promise<CommandOutcome> {
	const { text } = await host.call({ type: "get_last_assistant_text" });
	if (text === null || text.length === 0) {
		return { kind: "handled", text: "No agent message to copy." };
	}
	const copied = await host.copyText(text);
	return { kind: "handled", text: copied ? "Copied." : "Error: no clipboard available." };
}

async function runReloadCommand(host: CommandHost): Promise<CommandOutcome> {
	await host.call({ type: "reload" });
	await host.afterReload?.();
	return { kind: "handled", text: "Reloaded keybindings, extensions, skills, prompts, themes, and context files" };
}

async function runChangelogCommand(host: CommandHost): Promise<CommandOutcome> {
	const { markdown } = await host.call({ type: "get_changelog" });
	return { kind: "handled", text: markdown };
}

async function runCloneCommand(host: CommandHost): Promise<CommandOutcome> {
	try {
		const result = await host.call({ type: "clone" });
		return result.cancelled ? { kind: "handled" } : { kind: "handled", text: "Cloned to new session" };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (message.includes("no current entry")) return { kind: "handled", text: "Nothing to clone yet" };
		throw error;
	}
}

async function runImportCommand(args: string, host: CommandHost): Promise<CommandOutcome> {
	if (args.length === 0) {
		return { kind: "handled", text: "Usage: /import <path.jsonl>" };
	}
	const confirmed = await host.confirm("Import session", `Replace current session with ${args}?`);
	if (!confirmed) {
		return { kind: "handled", text: "Import cancelled" };
	}
	const result = await host.call({ type: "import_session", path: args });
	return result.cancelled
		? { kind: "handled", text: "Import cancelled" }
		: { kind: "handled", text: `Session imported from: ${args}` };
}
