/**
 * The transport-independent command handler.
 *
 * The RPC transport, the stdio transport and the session server all run the same commands; this
 * module holds the switch and nothing that writes to a socket, a stream or the terminal.
 */
import type { Command, SlashCommand } from "@earendil-works/pi-protocol";
import type { AgentSession } from "../../core/agent-session.ts";
import { prefixAutocompleteDescription } from "../../core/autocomplete-description.ts";
import { buildFooterState } from "./footer.ts";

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
	};
	/** The session commands act on; a switch or fork replaces it. */
	getSession(): AgentSession;
	/** Work that must settle before an extension-requested shutdown, such as a running prompt. */
	trackWork(work: Promise<unknown>): void;
}

/** The reply a command produces, as data or a message the transport turns into an error response. */
export type CommandReply = { data?: unknown; error?: string };

export type CommandOutcome =
	| { kind: "reply"; data?: unknown }
	| { kind: "reply-later"; reply: Promise<CommandReply> }
	| { kind: "error"; error: string }
	| { kind: "unknown"; type: string };

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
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
			return { kind: "reply", data: { disposition } };
		}

		case "follow_up": {
			const disposition = await session.followUp(command.message, command.images, { source: "rpc" });
			return { kind: "reply", data: { disposition } };
		}

		case "abort": {
			await session.abort();
			return { kind: "reply" };
		}

		case "clear_queue": {
			return { kind: "reply", data: session.clearQueue() };
		}

		case "new_session": {
			const options = command.parentSession ? { parentSession: command.parentSession } : undefined;
			const result = await ctx.runtimeHost.newSession(options);
			return { kind: "reply", data: result };
		}

		// =================================================================
		// State
		// =================================================================

		case "get_footer": {
			return { kind: "reply", data: buildFooterState(session) };
		}

		case "get_state": {
			return {
				kind: "reply",
				data: {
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
				},
			};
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
			return { kind: "reply", data: model };
		}

		case "cycle_model": {
			const result = await session.cycleModel(command.direction ?? "forward");
			return { kind: "reply", data: result ?? null };
		}

		case "get_available_models": {
			const models = session.modelRuntime.getAvailableSnapshot();
			return { kind: "reply", data: { models } };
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
			return { kind: "reply", data: level ? { level } : null };
		}

		case "get_available_thinking_levels": {
			const levels = session.getAvailableThinkingLevels();
			return { kind: "reply", data: { levels } };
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
			return { kind: "reply", data: result };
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
				return { kind: "reply", data: eventResult.result };
			}

			const result = await session.executeBash(command.command, undefined, {
				excludeFromContext: command.excludeFromContext,
				id: command.id,
				operations: eventResult?.operations,
			});
			return { kind: "reply", data: result };
		}

		case "abort_bash": {
			session.abortBash();
			return { kind: "reply" };
		}

		// =================================================================
		// Session
		// =================================================================

		case "get_session_stats": {
			return { kind: "reply", data: session.getSessionStats() };
		}

		case "export_html": {
			const path = await session.exportToHtml(command.outputPath);
			return { kind: "reply", data: { path } };
		}

		case "switch_session": {
			const result = await ctx.runtimeHost.switchSession(command.sessionPath);
			return { kind: "reply", data: result };
		}

		case "fork": {
			const result = await ctx.runtimeHost.fork(command.entryId);
			return { kind: "reply", data: { text: result.selectedText, cancelled: result.cancelled } };
		}

		case "clone": {
			const leafId = session.sessionManager.getLeafId();
			if (!leafId) {
				return { kind: "error", error: "Cannot clone session: no current entry selected" };
			}
			const result = await ctx.runtimeHost.fork(leafId, { position: "at" });
			return { kind: "reply", data: { cancelled: result.cancelled } };
		}

		case "get_fork_messages": {
			const messages = session.getUserMessagesForForking();
			return { kind: "reply", data: { messages } };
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
			return { kind: "reply", data: { entries, leafId: sessionManager.getLeafId() } };
		}

		case "get_tree": {
			const sessionManager = session.sessionManager;
			return { kind: "reply", data: { tree: sessionManager.getTree(), leafId: sessionManager.getLeafId() } };
		}

		case "get_last_assistant_text": {
			return { kind: "reply", data: { text: session.getLastAssistantText() } };
		}

		case "set_session_name": {
			const name = command.name.trim();
			if (!name) {
				return { kind: "error", error: "Session name cannot be empty" };
			}
			session.setSessionName(name);
			return { kind: "reply" };
		}

		// =================================================================
		// Messages
		// =================================================================

		case "get_messages": {
			return { kind: "reply", data: { messages: session.messages } };
		}

		// =================================================================
		// Commands (available for invocation via prompt)
		// =================================================================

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

			return { kind: "reply", data: { commands } };
		}

		default: {
			// A command this version does not know: the transport owns the error message.
			return { kind: "unknown", type: (command as { type: string }).type };
		}
	}
}
