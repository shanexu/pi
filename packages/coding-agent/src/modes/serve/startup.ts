/**
 * Builds the startup details a client renders in its header: loaded resources, model scope and
 * resource/runtime diagnostics.
 */
import { basename, join } from "node:path";
import type { StartupDiagnostic, StartupResourceItem, StartupState } from "@earendil-works/pi-protocol";
import { formatCrashExtensionHint } from "@earendil-works/pi-tui-client/crash-log";
import { APP_NAME } from "../../config.ts";
import type { AgentSession } from "../../core/agent-session.ts";
import type { AgentSessionRuntimeDiagnostic } from "../../core/agent-session-services.ts";
import { findExtensionStackMatches, takeUnnotifiedCrash } from "../../core/crash-log.ts";
import type { ResourceDiagnostic } from "../../core/diagnostics.ts";
import { BUILTIN_SLASH_COMMANDS } from "../../core/slash-commands.ts";
import type { SourceInfo } from "../../core/source-info.ts";

function resourceItem(name: string, path: string, sourceInfo?: SourceInfo): StartupResourceItem {
	return {
		name,
		path,
		...(sourceInfo
			? {
					source: sourceInfo.source,
					scope: sourceInfo.scope,
					...(sourceInfo.origin ? { origin: sourceInfo.origin } : {}),
					...(sourceInfo.baseDir ? { baseDir: sourceInfo.baseDir } : {}),
				}
			: {}),
	};
}

function diagnostic(category: StartupDiagnostic["category"], item: ResourceDiagnostic): StartupDiagnostic {
	return {
		category,
		type: item.type,
		message: item.message,
		...(item.path === undefined ? {} : { path: item.path }),
	};
}

function runtimeDiagnostic(item: AgentSessionRuntimeDiagnostic): StartupDiagnostic {
	return { category: "runtime", type: item.type, message: item.message };
}

function builtinCommandConflictDiagnostics(session: AgentSession): StartupDiagnostic[] {
	const builtinNames = new Set(BUILTIN_SLASH_COMMANDS.map((command) => command.name));
	return session.extensionRunner
		.getRegisteredCommands()
		.filter((command) => builtinNames.has(command.name))
		.map((command) => ({
			category: "extensions" as const,
			type: "warning" as const,
			message:
				command.invocationName === command.name
					? `Extension command '/${command.name}' conflicts with built-in interactive command. Skipping in autocomplete.`
					: `Extension command '/${command.name}' conflicts with built-in interactive command. Available as '/${command.invocationName}'.`,
			path: command.sourceInfo.path,
		}));
}

/** Builds the current startup state, consuming the runtime's unreported diagnostics once. */
export function buildStartupState(
	session: AgentSession,
	diagnostics: readonly AgentSessionRuntimeDiagnostic[],
	modelFallbackMessage?: string,
	agentDir?: string,
): StartupState {
	const loader = session.resourceLoader;
	const skillsResult = loader.getSkills();
	const promptsResult = loader.getPrompts();
	const themesResult = loader.getThemes();
	const extensionsResult = loader.getExtensions();
	const extensions = extensionsResult.extensions.filter((extension) => !extension.hidden);
	const systemPromptSource = loader.getSystemPromptSource();
	const context = [
		...(systemPromptSource ? [resourceItem(basename(systemPromptSource.path), systemPromptSource.path)] : []),
		...loader.getAppendSystemPromptSources().map((item) => resourceItem(basename(item.path), item.path)),
		...loader.getAgentsFiles().agentsFiles.map((item) => resourceItem(basename(item.path), item.path)),
	];
	const extensionIssues: StartupDiagnostic[] = [
		...extensionsResult.errors.map((error) => ({
			category: "extensions" as const,
			type: "error" as const,
			message: error.error,
			path: error.path,
		})),
		...(extensionsResult.warnings ?? []).map((warning) => ({
			category: "extensions" as const,
			type: "warning" as const,
			message: warning.warning,
			path: warning.path,
		})),
		...session.extensionRunner.getCommandDiagnostics().map((item) => diagnostic("extensions", item)),
		...builtinCommandConflictDiagnostics(session),
		...session.extensionRunner.getShortcutDiagnostics().map((item) => diagnostic("extensions", item)),
	];
	const crashRecord = agentDir ? takeUnnotifiedCrash(join(agentDir, "crashes.json")) : undefined;
	const crash = crashRecord
		? {
				kind: crashRecord.kind,
				message: crashRecord.message,
				timestamp: crashRecord.timestamp,
				extensionHint:
					formatCrashExtensionHint(
						findExtensionStackMatches(crashRecord.stack ?? undefined, extensionsResult.extensions),
						APP_NAME,
					) ?? undefined,
			}
		: undefined;
	const allDiagnostics = [
		...skillsResult.diagnostics.map((item) => diagnostic("skills", item)),
		...promptsResult.diagnostics.map((item) => diagnostic("prompts", item)),
		...themesResult.diagnostics.map((item) => diagnostic("themes", item)),
		...extensionIssues,
		...diagnostics.map(runtimeDiagnostic),
		...(modelFallbackMessage
			? [{ category: "runtime" as const, type: "warning" as const, message: modelFallbackMessage }]
			: []),
	];
	return {
		modelScope: session.scopedModels.map((scoped) => ({
			provider: scoped.model.provider,
			id: scoped.model.id,
			...(scoped.thinkingLevel ? { thinkingLevel: scoped.thinkingLevel } : {}),
		})),
		context,
		skills: skillsResult.skills.map((skill) => resourceItem(skill.name, skill.filePath, skill.sourceInfo)),
		prompts: session.promptTemplates.map((prompt) =>
			resourceItem(`/${prompt.name}`, prompt.filePath, prompt.sourceInfo),
		),
		extensions: extensions.map((extension) => ({
			...resourceItem(
				extension.sourceInfo?.source ?? basename(extension.path),
				extension.path,
				extension.sourceInfo,
			),
			resolvedPath: extension.resolvedPath,
		})),
		diagnostics: allDiagnostics,
		...(crash ? { crash } : {}),
	};
}
