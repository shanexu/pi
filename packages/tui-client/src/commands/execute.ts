/**
 * Runs one parsed editor submission: built-in commands through the protocol, session commands through a
 * prompt, and everything else as a rendered error or a plain prompt.
 */
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { CLIENT_SLASH_COMMANDS } from "./builtin.ts";
import type { CommandHost } from "./host.ts";
import type { ParsedInput } from "./parse.ts";

export type CommandOutcome = { kind: "handled"; text?: string } | { kind: "prompt"; text: string } | { kind: "detach" };

interface ModelSummary {
	provider: string;
	id: string;
}

interface SessionStateSummary {
	sessionId: string;
	sessionName?: string;
	sessionFile?: string;
	model: ModelSummary;
	thinkingLevel: string;
}

interface SessionStatsSummary {
	totalMessages: number;
	tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
	cost: number;
}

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
			case "model":
				return await runModelCommand(args, host);
			case "thinking":
				return await runThinkingCommand(args, host);
			case "compact":
				return await runCompactCommand(args, host);
			case "new":
				await host.call({ type: "new_session" });
				return { kind: "handled", text: "Started a new session." };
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

async function runModelCommand(args: string, host: CommandHost): Promise<CommandOutcome> {
	const models = readModels(await host.call({ type: "get_available_models" }));
	if (models === undefined) {
		return { kind: "handled", text: "Error: the session sent no model list." };
	}
	if (args.length === 0) {
		const lines = ["Models:", ""];
		for (const model of models.slice(0, 20)) {
			lines.push(`  ${model.provider}/${model.id}`);
		}
		if (models.length > 20) {
			lines.push(`  … ${models.length - 20} more; /model <provider/model>`);
		}
		return { kind: "handled", text: lines.join("\n") };
	}
	const matches = models.filter((model) => `${model.provider}/${model.id}` === args || model.id === args);
	const candidates =
		matches.length > 0 ? matches : models.filter((model) => `${model.provider}/${model.id}`.includes(args));
	if (candidates.length === 0) {
		return { kind: "handled", text: `No model matches ${args}. Run /model to list them.` };
	}
	if (candidates.length > 1) {
		const list = candidates
			.slice(0, 8)
			.map((model) => `${model.provider}/${model.id}`)
			.join(", ");
		return { kind: "handled", text: `Several models match ${args}: ${list}` };
	}
	const chosen = candidates[0] as ModelSummary;
	await host.call({ type: "set_model", provider: chosen.provider, modelId: chosen.id });
	return { kind: "handled", text: `Model: ${chosen.provider}/${chosen.id}` };
}

async function runThinkingCommand(args: string, host: CommandHost): Promise<CommandOutcome> {
	const levels = readThinkingLevels(await host.call({ type: "get_available_thinking_levels" }));
	if (levels === undefined) {
		return { kind: "handled", text: "Error: the session sent no thinking levels." };
	}
	if (args.length === 0) {
		return { kind: "handled", text: `Thinking levels: ${levels.join(", ")}` };
	}
	const match = levels.find((level) => level === args);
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
	const state = readSessionState(await host.call({ type: "get_state" }));
	if (state === undefined) {
		return { kind: "handled", text: "Error: the session sent no state." };
	}
	const lines = [
		`Session: ${state.sessionName ?? "(unnamed)"} (${state.sessionId})`,
		`Model: ${state.model.provider}/${state.model.id}`,
		`Thinking: ${state.thinkingLevel}`,
	];
	if (state.sessionFile !== undefined) {
		lines.push(`File: ${state.sessionFile}`);
	}
	return { kind: "handled", text: lines.join("\n") };
}

async function runStatusCommand(host: CommandHost): Promise<CommandOutcome> {
	const stats = readSessionStats(await host.call({ type: "get_session_stats" }));
	if (stats === undefined) {
		return { kind: "handled", text: "Error: the session sent no statistics." };
	}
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
	const data = await host.call(
		args.length === 0 ? { type: "export_html" } : { type: "export_html", outputPath: args },
	);
	const path = readExportedPath(data);
	if (path === undefined) {
		return { kind: "handled", text: "Exported." };
	}
	return { kind: "handled", text: `Exported: ${path}` };
}

async function runCopyCommand(host: CommandHost): Promise<CommandOutcome> {
	const text = readLastAssistantText(await host.call({ type: "get_last_assistant_text" }));
	if (text === undefined || text.length === 0) {
		return { kind: "handled", text: "No agent message to copy." };
	}
	const copied = await host.copyText(text);
	return { kind: "handled", text: copied ? "Copied." : "Error: no clipboard available." };
}

// Response payloads are `unknown` on the wire; these readers are the client's only trust boundary for them.
function readModels(data: unknown): ModelSummary[] | undefined {
	if (!isRecord(data) || !Array.isArray(data.models)) {
		return undefined;
	}
	const models: ModelSummary[] = [];
	for (const entry of data.models) {
		if (isRecord(entry) && typeof entry.provider === "string" && typeof entry.id === "string") {
			models.push({ provider: entry.provider, id: entry.id });
		}
	}
	return models;
}

const THINKING_LEVELS: ReadonlySet<string> = new Set<ThinkingLevel>([
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
]);

function readThinkingLevels(data: unknown): ThinkingLevel[] | undefined {
	if (!isRecord(data) || !Array.isArray(data.levels)) {
		return undefined;
	}
	return data.levels.filter(
		(level): level is ThinkingLevel => typeof level === "string" && THINKING_LEVELS.has(level),
	);
}

function readSessionState(data: unknown): SessionStateSummary | undefined {
	if (!isRecord(data) || typeof data.sessionId !== "string" || typeof data.thinkingLevel !== "string") {
		return undefined;
	}
	const model = readModel(data.model);
	if (model === undefined) {
		return undefined;
	}
	return {
		sessionId: data.sessionId,
		model,
		thinkingLevel: data.thinkingLevel,
		...(typeof data.sessionName === "string" ? { sessionName: data.sessionName } : {}),
		...(typeof data.sessionFile === "string" ? { sessionFile: data.sessionFile } : {}),
	};
}

function readModel(data: unknown): ModelSummary | undefined {
	if (!isRecord(data) || typeof data.provider !== "string" || typeof data.id !== "string") {
		return undefined;
	}
	return { provider: data.provider, id: data.id };
}

function readSessionStats(data: unknown): SessionStatsSummary | undefined {
	if (!isRecord(data) || typeof data.totalMessages !== "number" || typeof data.cost !== "number") {
		return undefined;
	}
	const tokens = data.tokens;
	if (!isRecord(tokens)) {
		return undefined;
	}
	const input = numberField(tokens, "input");
	const output = numberField(tokens, "output");
	const cacheRead = numberField(tokens, "cacheRead");
	const cacheWrite = numberField(tokens, "cacheWrite");
	const total = numberField(tokens, "total");
	if (
		input === undefined ||
		output === undefined ||
		cacheRead === undefined ||
		cacheWrite === undefined ||
		total === undefined
	) {
		return undefined;
	}
	return {
		totalMessages: data.totalMessages,
		cost: data.cost,
		tokens: { input, output, cacheRead, cacheWrite, total },
	};
}

function readExportedPath(data: unknown): string | undefined {
	return isRecord(data) && typeof data.path === "string" ? data.path : undefined;
}

function readLastAssistantText(data: unknown): string | undefined {
	return isRecord(data) && typeof data.text === "string" ? data.text : undefined;
}

function numberField(record: Record<string, unknown>, key: string): number | undefined {
	const value = record[key];
	return typeof value === "number" ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}
