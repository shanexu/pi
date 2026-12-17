/**
 * Builds the startup details a client renders in its header: loaded resources, model scope and
 * resource/runtime diagnostics.
 */
import { basename } from "node:path";
import type { StartupDiagnostic, StartupResourceItem, StartupState } from "@earendil-works/pi-protocol";
import type { AgentSession } from "../../core/agent-session.ts";
import type { AgentSessionRuntimeDiagnostic } from "../../core/agent-session-services.ts";
import type { ResourceDiagnostic } from "../../core/diagnostics.ts";
import type { SourceInfo } from "../../core/source-info.ts";

function resourceItem(name: string, path: string, sourceInfo?: SourceInfo): StartupResourceItem {
	return {
		name,
		path,
		...(sourceInfo ? { source: sourceInfo.source, scope: sourceInfo.scope } : {}),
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

/** Builds the current startup state, consuming the runtime's unreported diagnostics once. */
export function buildStartupState(
	session: AgentSession,
	diagnostics: readonly AgentSessionRuntimeDiagnostic[],
	modelFallbackMessage?: string,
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
		...session.extensionRunner.getShortcutDiagnostics().map((item) => diagnostic("extensions", item)),
	];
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
		extensions: extensions.map((extension) =>
			resourceItem(extension.sourceInfo?.source ?? basename(extension.path), extension.path, extension.sourceInfo),
		),
		diagnostics: allDiagnostics,
	};
}
