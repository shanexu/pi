/**
 * Data-only extension UI messages carried over the protocol; no component or callback crosses the boundary.
 *
 * These are request and response bodies. The record that carries one supplies its `id` and, from the
 * server, its `seq`, so nothing here repeats them.
 */

/** Animation settings for the working indicator; empty frames hide the spinner. */
export interface WorkingIndicatorOptions {
	frames?: string[];
	intervalMs?: number;
}

/** What a dialog is waiting for, reported as blocked program status. */
export type ExtensionUIBlockedKind = "permission" | "question" | "auth";

export type ExtensionUIRequest =
	| {
			method: "select";
			title: string;
			options: string[];
			timeout?: number;
			blockedKind?: ExtensionUIBlockedKind;
	  }
	| {
			method: "confirm";
			title: string;
			message: string;
			timeout?: number;
			blockedKind?: ExtensionUIBlockedKind;
	  }
	| {
			method: "input";
			title: string;
			placeholder?: string;
			timeout?: number;
			blockedKind?: ExtensionUIBlockedKind;
	  }
	| { method: "editor"; title: string; prefill?: string }
	| { method: "notify"; message: string; notifyType?: "info" | "warning" | "error" }
	| { method: "setStatus"; statusKey: string; statusText: string | undefined }
	| {
			method: "setWidget";
			widgetKey: string;
			widgetLines: string[] | undefined;
			widgetPlacement?: "aboveEditor" | "belowEditor";
	  }
	| { method: "setTitle"; title: string }
	| { method: "set_editor_text"; text: string }
	| { method: "setWorkingMessage"; message?: string }
	| { method: "setWorkingVisible"; visible: boolean }
	| { method: "setWorkingIndicator"; options?: WorkingIndicatorOptions }
	| { method: "setHiddenThinkingLabel"; label?: string };

export type ExtensionUIResponse = { value: string } | { confirmed: boolean } | { cancelled: true };
