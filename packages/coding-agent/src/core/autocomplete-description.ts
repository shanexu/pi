/** Source-tag prefixes for autocomplete descriptions, shared by the interactive mode and the session server. */
import { parseGitUrl } from "../utils/git.ts";
import type { SourceInfo } from "./source-info.ts";

/** The `[u]`/`[p:...]` source tag an autocomplete item shows before its description, if any. */
export function getAutocompleteSourceTag(sourceInfo?: SourceInfo): string | undefined {
	// Built-in extension commands are untagged, like built-in commands.
	if (!sourceInfo || sourceInfo.source === "builtin") {
		return undefined;
	}

	const scopePrefix = sourceInfo.scope === "user" ? "u" : sourceInfo.scope === "project" ? "p" : "t";
	const source = sourceInfo.source.trim();

	if (source === "auto" || source === "local" || source === "cli") {
		return scopePrefix;
	}

	if (source.startsWith("npm:")) {
		return `${scopePrefix}:${source}`;
	}

	const gitSource = parseGitUrl(source);
	if (gitSource) {
		const ref = gitSource.ref ? `@${gitSource.ref}` : "";
		return `${scopePrefix}:git:${gitSource.host}/${gitSource.path}${ref}`;
	}

	return scopePrefix;
}

/** Prepends the source tag to a description, as the interactive mode does. */
export function prefixAutocompleteDescription(
	description: string | undefined,
	sourceInfo?: SourceInfo,
): string | undefined {
	const sourceTag = getAutocompleteSourceTag(sourceInfo);
	if (!sourceTag) {
		return description;
	}
	return description ? `[${sourceTag}] ${description}` : `[${sourceTag}]`;
}
