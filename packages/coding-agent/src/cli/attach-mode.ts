/**
 * When plain `pi` starts a server and attaches a client to it instead of running the interactive mode
 * in this process.
 */

/** Flags that keep the old in-process interactive mode for one release. */
const LEGACY_INTERACTIVE_ENV = "EXPERIMENTAL_LEGACY_INTERACTIVE";

const isTruthy = (value: string | undefined): boolean =>
	value !== undefined && (value === "1" || value.toLowerCase() === "true" || value.toLowerCase() === "yes");

export interface AttachedClientDecision {
	env: NodeJS.ProcessEnv;
	/** An explicit `--tui-mode`; the attached client has no fullscreen mode yet. */
	tuiMode?: "regular" | "fullscreen";
	/** The startup benchmark measures the in-process interactive mode. */
	startupBenchmark?: boolean;
}

/**
 * Whether this interactive start runs as a server plus attached client. The legacy flag, an explicit TUI
 * mode and the startup benchmark keep the in-process interactive mode.
 */
export function shouldUseAttachedClient(decision: AttachedClientDecision): boolean {
	if (isTruthy(decision.env[LEGACY_INTERACTIVE_ENV])) {
		return false;
	}
	if (decision.tuiMode !== undefined) {
		return false;
	}
	if (decision.startupBenchmark === true) {
		return false;
	}
	return true;
}
