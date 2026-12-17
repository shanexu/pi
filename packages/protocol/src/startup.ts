/**
 * Startup information a session server exposes for the client's header, loaded resources and diagnostics.
 */
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";

/** One loaded resource listed in the startup details. */
export interface StartupResourceItem {
	name: string;
	path: string;
	/** Where the resource came from, such as a package source or "local". */
	source?: string;
	scope?: "user" | "project" | "temporary";
	/** Resolved extension entry path, used to match crash stack frames. */
	resolvedPath?: string;
	origin?: "package" | "top-level";
	baseDir?: string;
}

/** A problem found while loading resources or starting the runtime. */
export interface StartupDiagnostic {
	category: "skills" | "prompts" | "extensions" | "themes" | "runtime";
	type: "info" | "warning" | "error" | "collision";
	message: string;
	path?: string;
}

/** A model in the session's model scope. */
export interface StartupModelScopeItem {
	provider: string;
	id: string;
	thinkingLevel?: ThinkingLevel;
}

/** A previous crash or lost terminal that the next client start announces once. */
export interface StartupCrash {
	kind: "uncaught_exception" | "fatal_error" | "terminal_lost";
	message: string;
	timestamp: string;
	extensionHint?: string;
}

/** Everything the client needs to render the startup header and details. */
export interface StartupState {
	modelScope: StartupModelScopeItem[];
	context: StartupResourceItem[];
	skills: StartupResourceItem[];
	prompts: StartupResourceItem[];
	extensions: StartupResourceItem[];
	diagnostics: StartupDiagnostic[];
	crash?: StartupCrash;
}
