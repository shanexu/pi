/**
 * The transport-independent command handler.
 *
 * The RPC transport, the stdio transport and the session server all run the same commands; this
 * module holds the switch and nothing that writes to a socket, a stream or the terminal.
 */
import type {
	Command,
	CommandResultMap,
	CommandResultOf,
	CommandType,
	SlashCommand,
} from "@earendil-works/pi-protocol";
import { getChangelogPath } from "../../config.ts";
import type { AgentSession } from "../../core/agent-session.ts";
import type { AgentSessionRuntimeDiagnostic } from "../../core/agent-session-services.ts";
import { prefixAutocompleteDescription } from "../../core/autocomplete-description.ts";
import { computeCacheWaste } from "../../core/cache-stats.ts";
import { formatCacheWarmingStatus } from "../../core/cache-warmer.ts";
import {
	deleteSessionFile,
	importStoredSession,
	listStoredSessions,
	renameStoredSession,
} from "../../core/session-files.ts";
import { getUsageCostBreakdown } from "../../core/usage-totals.ts";
import { normalizeChangelogLinks, parseChangelog } from "../../utils/changelog.ts";
import type { ServerAuth } from "./auth.ts";
import { handleBugReportCommand } from "./bug-report.ts";
import { buildFooterState } from "./footer.ts";
import {
	applyScopedModelsChange,
	applySettingChange,
	applyThemeChange,
	buildScopedModelsState,
	buildSettingsView,
	buildThemeState,
} from "./settings-view.ts";
import { buildStartupState } from "./startup.ts";
import { applyTrustUpdates, buildTrustState } from "./trust-view.ts";

/** What a command needs from the process it runs in. */
export interface CommandContext {
	/** The runtime operations a command needs; AgentSessionRuntime satisfies this. */
	runtimeHost: {
		newSession(options?: { parentSession?: string }): Promise<{ cancelled: boolean }>;
		fork(
			entryId: string,
			options?: { position?: "before" | "at" },
		): Promise<{ selectedText?: string; cancelled: boolean }>;
		switchSession(sessionPath: string): Promise<{ cancelled: boolean }>;
		importFromJsonl(inputPath: string, cwdOverride?: string): Promise<{ cancelled: boolean }>;
		/** The process services the commands read, such as the project trust store's agent dir. */
		services: { agentDir: string };
		/** Diagnostics collected while creating the current runtime. */
		diagnostics: readonly AgentSessionRuntimeDiagnostic[];
		/** A warning when the configured model could not be restored. */
		modelFallbackMessage: string | undefined;
		/** Returns runtime diagnostics the client has not been shown yet. */
		takeUnreportedDiagnostics(): AgentSessionRuntimeDiagnostic[];
	};
	/** The session commands act on; a switch or fork replaces it. */
	getSession(): AgentSession;
	/** Work that must settle before an extension-requested shutdown, such as a running prompt. */
	trackWork(work: Promise<unknown>): void;
	/** The server's login broker; present only for clients that declared the auth capability. */
	auth?: ServerAuth;
}

/** The reply a command produces, as data or a message the transport turns into an error response. */
export type CommandReply = { data?: CommandResultMap[CommandType]; error?: string };

export type CommandOutcome =
	| { kind: "reply"; data?: CommandResultMap[CommandType] }
	| { kind: "reply-later"; reply: Promise<CommandReply> }
	| { kind: "error"; error: string }
	| { kind: "unknown"; type: string };

/** A reply whose data the protocol types for this command. */
function reply<K extends CommandType>(_command: K, data: CommandResultOf<K>): CommandOutcome {
	return { kind: "reply", data };
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function authUnavailable(): CommandOutcome {
	return { kind: "error", error: "Authentication requires a client with the auth capability." };
}

export async function dispatchCommand(ctx: CommandContext, command: Command): Promise<CommandOutcome> {
	const session = ctx.getSession();

	switch (command.type) {
		// =================================================================
		// Prompting
		// =================================================================

		case "prompt": {
			// The authoritative response is the preflight result, which only the session can produce;
			// a client therefore gets reply-later and the transport writes the response when it settles.
			let preflightSucceeded = false;
			let resolveReply = (_reply: CommandReply) => {};
			const reply = new Promise<CommandReply>((resolve) => {
				resolveReply = resolve;
			});
			const running = session
				.prompt(command.message, {
					images: command.images,
					streamingBehavior: command.streamingBehavior,
					source: "rpc",
					preflightResult: (disposition) => {
						preflightSucceeded = true;
						resolveReply({ data: { disposition } });
					},
				})
				.catch((error: unknown) => {
					// A prompt that started and failed later already answered; do not answer twice.
					if (!preflightSucceeded) resolveReply({ error: messageOf(error) });
				});
			ctx.trackWork(running);
			return { kind: "reply-later", reply };
		}

		case "steer": {
			const disposition = await session.steer(command.message, command.images, { source: "rpc" });
			return reply("steer", { disposition });
		}

		case "follow_up": {
			const disposition = await session.followUp(command.message, command.images, { source: "rpc" });
			return reply("follow_up", { disposition });
		}

		case "abort": {
			await session.abort();
			return { kind: "reply" };
		}

		case "abort_branch_summary": {
			session.abortBranchSummary();
			return { kind: "reply" };
		}

		case "clear_queue": {
			return reply("clear_queue", session.clearQueue());
		}

		case "new_session": {
			const options = command.parentSession ? { parentSession: command.parentSession } : undefined;
			const result = await ctx.runtimeHost.newSession(options);
			return reply("new_session", result);
		}

		// =================================================================
		// State
		// =================================================================

		case "get_footer": {
			return reply("get_footer", buildFooterState(session));
		}
		case "get_startup": {
			return reply(
				"get_startup",
				buildStartupState(
					session,
					ctx.runtimeHost.takeUnreportedDiagnostics(),
					ctx.runtimeHost.modelFallbackMessage,
					ctx.runtimeHost.services.agentDir,
				),
			);
		}

		case "get_state": {
			return reply("get_state", {
				model: session.model,
				thinkingLevel: session.thinkingLevel,
				isStreaming: session.isStreaming,
				isCompacting: session.isCompacting,
				steeringMode: session.steeringMode,
				followUpMode: session.followUpMode,
				sessionFile: session.sessionFile,
				sessionId: session.sessionId,
				sessionName: session.sessionName,
				autoCompactionEnabled: session.autoCompactionEnabled,
				messageCount: session.messages.length,
				pendingMessageCount: session.pendingMessageCount,
			});
		}

		// =================================================================
		// Model
		// =================================================================

		case "set_model": {
			const models = session.modelRuntime.getAvailableSnapshot();
			const model = models.find((m) => m.provider === command.provider && m.id === command.modelId);
			if (!model) {
				return { kind: "error", error: `Model not found: ${command.provider}/${command.modelId}` };
			}
			await session.setModel(model);
			return reply("set_model", model);
		}

		case "cycle_model": {
			const result = await session.cycleModel(command.direction ?? "forward");
			return reply("cycle_model", result ?? null);
		}

		case "get_available_models": {
			const models = session.modelRuntime.getAvailableSnapshot();
			return reply("get_available_models", { models });
		}

		// =================================================================
		// Thinking
		// =================================================================

		case "set_thinking_level": {
			session.setThinkingLevel(command.level);
			return { kind: "reply" };
		}

		case "cycle_thinking_level": {
			const level = session.cycleThinkingLevel();
			return reply("cycle_thinking_level", level ? { level } : null);
		}

		case "get_available_thinking_levels": {
			const levels = session.getAvailableThinkingLevels();
			return reply("get_available_thinking_levels", { levels });
		}

		// =================================================================
		// Queue modes
		// =================================================================

		case "set_steering_mode": {
			session.setSteeringMode(command.mode);
			return { kind: "reply" };
		}

		case "set_follow_up_mode": {
			session.setFollowUpMode(command.mode);
			return { kind: "reply" };
		}

		// =================================================================
		// Compaction
		// =================================================================

		case "compact": {
			const result = await session.compact(command.customInstructions);
			return reply("compact", result);
		}

		case "set_auto_compaction": {
			session.setAutoCompactionEnabled(command.enabled);
			return { kind: "reply" };
		}

		// =================================================================
		// Retry
		// =================================================================

		case "set_auto_retry": {
			session.setAutoRetryEnabled(command.enabled);
			return { kind: "reply" };
		}

		case "abort_retry": {
			session.abortRetry();
			return { kind: "reply" };
		}

		// =================================================================
		// Bash
		// =================================================================

		case "bash": {
			const eventResult = await session.extensionRunner.emitUserBash({
				type: "user_bash",
				command: command.command,
				excludeFromContext: command.excludeFromContext ?? false,
				cwd: session.sessionManager.getCwd(),
			});

			if (eventResult?.result) {
				session.recordBashResult(command.command, eventResult.result, {
					excludeFromContext: command.excludeFromContext,
				});
				return reply("bash", eventResult.result);
			}

			const result = await session.executeBash(command.command, undefined, {
				excludeFromContext: command.excludeFromContext,
				id: command.id,
				operations: eventResult?.operations,
			});
			return reply("bash", result);
		}

		case "abort_bash": {
			session.abortBash();
			return { kind: "reply" };
		}

		// =================================================================
		// Session
		// =================================================================

		case "get_session_stats": {
			const stats = session.getSessionStats();
			const entries = session.sessionManager.getEntries();
			let latestCacheHitRate: number | undefined;
			for (const entry of entries) {
				if (entry.type !== "message" || entry.message.role !== "assistant") continue;
				const promptTokens =
					entry.message.usage.input + entry.message.usage.cacheRead + entry.message.usage.cacheWrite;
				latestCacheHitRate = promptTokens > 0 ? (entry.message.usage.cacheRead / promptTokens) * 100 : undefined;
			}
			const cacheWarmingStatus = session.cacheWarmingStatus;
			const data = {
				...stats,
				...(session.sessionManager.getSessionName() === undefined
					? {}
					: { sessionName: session.sessionManager.getSessionName() }),
				entryCount: entries.length,
				leafId: session.sessionManager.getLeafId(),
				...(latestCacheHitRate === undefined ? {} : { latestCacheHitRate }),
				autoCompactionEnabled: session.autoCompactionEnabled,
				autoRetryEnabled: session.autoRetryEnabled,
				cacheWarmingMode: session.settingsManager.getCacheWarmingMode(),
				...(cacheWarmingStatus === undefined
					? {}
					: { cacheWarmingStatus: formatCacheWarmingStatus(cacheWarmingStatus) }),
				cacheWaste: computeCacheWaste(entries, session.modelRuntime),
				usageBreakdown: getUsageCostBreakdown(entries),
			};
			return reply("get_session_stats", data);
		}

		case "export_html": {
			const path = await session.exportToHtml(command.outputPath);
			return reply("export_html", { path });
		}

		case "switch_session": {
			const result = await ctx.runtimeHost.switchSession(command.sessionPath);
			return reply("switch_session", result);
		}

		case "fork": {
			const result = await ctx.runtimeHost.fork(command.entryId);
			return reply("fork", { text: result.selectedText, cancelled: result.cancelled });
		}

		case "clone": {
			const leafId = session.sessionManager.getLeafId();
			if (!leafId) {
				return { kind: "error", error: "Cannot clone session: no current entry selected" };
			}
			const result = await ctx.runtimeHost.fork(leafId, { position: "at" });
			return reply("clone", { cancelled: result.cancelled });
		}

		case "get_fork_messages": {
			const messages = session.getUserMessagesForForking();
			return reply("get_fork_messages", { messages });
		}

		case "get_entries": {
			const sessionManager = session.sessionManager;
			let entries = sessionManager.getEntries();
			if (command.since !== undefined) {
				const sinceIndex = entries.findIndex((e) => e.id === command.since);
				if (sinceIndex === -1) {
					return { kind: "error", error: `Entry not found: ${command.since}` };
				}
				entries = entries.slice(sinceIndex + 1);
			}
			return reply("get_entries", { entries, leafId: sessionManager.getLeafId() });
		}

		case "get_tree": {
			const sessionManager = session.sessionManager;
			return reply("get_tree", { tree: sessionManager.getTree(), leafId: sessionManager.getLeafId() });
		}

		case "get_last_assistant_text": {
			return reply("get_last_assistant_text", { text: session.getLastAssistantText() ?? null });
		}

		case "set_session_name": {
			const name = command.name.trim();
			if (!name) {
				return { kind: "error", error: "Session name cannot be empty" };
			}
			session.setSessionName(name);
			return { kind: "reply" };
		}

		case "navigate_tree": {
			const result = await session.navigateTree(command.entryId, {
				summarize: command.summarize,
				customInstructions: command.customInstructions,
			});
			const outcome: CommandResultMap["navigate_tree"] = { cancelled: result.cancelled };
			if (result.editorText !== undefined) outcome.editorText = result.editorText;
			if (result.aborted !== undefined) outcome.aborted = result.aborted;
			return reply("navigate_tree", outcome);
		}

		case "set_label": {
			session.sessionManager.appendLabelChange(command.entryId, command.label);
			return { kind: "reply" };
		}

		// =================================================================
		// Session list
		// =================================================================

		case "get_sessions": {
			const sessionManager = session.sessionManager;
			const sessions = await listStoredSessions(
				sessionManager.getCwd(),
				sessionManager.getCustomSessionDir(),
				command.scope ?? "current",
			);
			return reply("get_sessions", { sessions });
		}

		case "delete_session": {
			return reply("delete_session", await deleteSessionFile(command.sessionPath));
		}

		case "rename_session": {
			renameStoredSession(command.sessionPath, command.name);
			return { kind: "reply" };
		}

		case "import_session": {
			const result = await importStoredSession(
				(inputPath, cwdOverride) => ctx.runtimeHost.importFromJsonl(inputPath, cwdOverride),
				command.path,
				command.cwdOverride,
			);
			return reply("import_session", result);
		}

		// =================================================================
		// Settings
		// =================================================================

		case "get_settings": {
			return reply("get_settings", buildSettingsView(session));
		}

		case "set_setting": {
			return reply("set_setting", applySettingChange(session, command.change));
		}

		// =================================================================
		// Themes
		// =================================================================

		case "get_themes": {
			return reply("get_themes", buildThemeState(session));
		}

		case "set_theme": {
			return reply("set_theme", applyThemeChange(session, command.theme));
		}

		// =================================================================
		// Scoped models
		// =================================================================

		case "get_scoped_models": {
			return reply("get_scoped_models", buildScopedModelsState(session));
		}

		case "set_scoped_models": {
			return reply(
				"set_scoped_models",
				applyScopedModelsChange(session, command.enabledModelIds, command.persist ?? false),
			);
		}

		// =================================================================
		// Project trust
		// =================================================================

		case "get_trust": {
			return reply("get_trust", buildTrustState(session, ctx.runtimeHost.services.agentDir));
		}

		case "set_trust": {
			return reply("set_trust", applyTrustUpdates(session, ctx.runtimeHost.services.agentDir, command.updates));
		}

		// =================================================================
		// Authentication
		// =================================================================

		case "get_login_providers": {
			if (!ctx.auth) return authUnavailable();
			return reply("get_login_providers", { providers: ctx.auth.loginProviders(session) });
		}

		case "get_logout_providers": {
			if (!ctx.auth) return authUnavailable();
			try {
				return reply("get_logout_providers", { providers: await ctx.auth.logoutProviders(session) });
			} catch (error: unknown) {
				return {
					kind: "error",
					error: `Could not read stored credentials: ${messageOf(error)}`,
				};
			}
		}

		case "login": {
			if (!ctx.auth) return authUnavailable();
			return reply("login", await ctx.auth.login(session, command.loginId, command.providerId, command.authType));
		}

		case "logout": {
			if (!ctx.auth) return authUnavailable();
			return reply("logout", await ctx.auth.logout(session, command.providerId, command.authType));
		}

		// =================================================================
		// Runtime
		// =================================================================

		case "reload": {
			await session.reload();
			return { kind: "reply" };
		}

		case "get_changelog": {
			const entries = parseChangelog(getChangelogPath());
			const markdown =
				entries.length > 0
					? entries
							.slice()
							.reverse()
							.map((entry) => normalizeChangelogLinks(entry.content, entry))
							.join("\n\n")
					: "No changelog entries found.";
			return reply("get_changelog", { markdown });
		}

		// =================================================================
		// Messages
		// =================================================================

		case "get_messages": {
			return reply("get_messages", { messages: session.messages });
		}

		// =================================================================
		// Commands (available for invocation via prompt)
		// =================================================================

		// =================================================================
		// Bug report
		// =================================================================

		case "get_bug_report_context":
		case "summarize_bug_report":
		case "abort_bug_report":
		case "prepare_bug_report":
		case "deliver_bug_report":
			return handleBugReportCommand(ctx, command);

		case "get_commands": {
			const commands: SlashCommand[] = [];

			for (const registered of session.extensionRunner.getRegisteredCommands()) {
				commands.push({
					name: registered.invocationName,
					description: prefixAutocompleteDescription(registered.description, registered.sourceInfo),
					source: "extension",
					sourceInfo: registered.sourceInfo,
				});
			}

			for (const template of session.promptTemplates) {
				commands.push({
					name: template.name,
					description: prefixAutocompleteDescription(template.description, template.sourceInfo),
					...(template.argumentHint ? { argumentHint: template.argumentHint } : {}),
					source: "prompt",
					sourceInfo: template.sourceInfo,
				});
			}

			for (const skill of session.resourceLoader.getSkills().skills) {
				commands.push({
					name: `skill:${skill.name}`,
					description: prefixAutocompleteDescription(skill.description, skill.sourceInfo),
					source: "skill",
					sourceInfo: skill.sourceInfo,
				});
			}

			return reply("get_commands", { commands });
		}

		case "get_argument_completions": {
			const registered = session.extensionRunner
				.getRegisteredCommands()
				.find((item) => item.invocationName === command.command);
			if (!registered?.getArgumentCompletions) {
				return reply("get_argument_completions", { items: null });
			}
			const items = await registered.getArgumentCompletions(command.argumentPrefix);
			return reply("get_argument_completions", {
				items:
					items === null || items === undefined
						? null
						: items.map((item) => ({
								value: item.value,
								label: item.label,
								...(item.description === undefined ? {} : { description: item.description }),
							})),
			});
		}

		default: {
			// A command this version does not know: the transport owns the error message.
			return { kind: "unknown", type: (command as { type: string }).type };
		}
	}
}
