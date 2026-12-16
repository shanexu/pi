/**
 * What a presentation hands to a tool, message, or entry renderer, and what the renderer gives back.
 * The same shapes describe extension renderers in coding-agent; the attached client only draws them.
 */
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type { CustomMessage } from "@earendil-works/pi-protocol";
import type { Component, Keybinding } from "@earendil-works/pi-tui";
import type { Theme } from "../theme/theme.ts";

/** Formats the host's configured keybindings for display. */
export interface KeybindingHints {
	/** Configured keys for a keybinding id, for example `"ctrl+o"`. Empty when the id has no keys. */
	keyText(keybinding: Keybinding): string;

	/** Configured keys followed by a description, styled as a hint, for example `"ctrl+o to expand"`. */
	keyHint(keybinding: Keybinding, description: string): string;
}

/** Rendering options for tool results. */
export interface ToolRenderResultOptions {
	/** Whether the result view is expanded */
	expanded: boolean;
	/** Whether this is a partial/streaming result */
	isPartial: boolean;
}

/** Context passed to tool renderers. */
export interface ToolRenderContext<TState = any, TArgs = any> extends KeybindingHints {
	/** Current tool call arguments. Shared across call/result renders for the same tool call. */
	args: TArgs;
	/** Unique id for this tool execution. Stable across call/result renders for the same tool call. */
	toolCallId: string;
	/** Invalidate just this tool execution component for redraw. */
	invalidate: () => void;
	/** Previously returned component for this render slot, if any. */
	lastComponent: Component | undefined;
	/** Shared renderer state for this tool row. */
	state: TState;
	/** Working directory for this tool execution. */
	cwd: string;
	/** Whether the tool execution has started. */
	executionStarted: boolean;
	/** Whether the tool call arguments are complete. */
	argsComplete: boolean;
	/** Whether the tool result is partial/streaming. */
	isPartial: boolean;
	/** Whether the result view is expanded. */
	expanded: boolean;
	/** Whether inline images are currently shown in the TUI. */
	showImages: boolean;
	/** Whether the current result is an error. */
	isError: boolean;
	/** Milliseconds the tool's execution took, from the final result; absent while it runs. */
	durationMs: number | undefined;
	/** Horizontal padding configured by the outputPad setting. Renderers with `renderShell: "self"` apply it themselves. */
	outputPad: number;
}

/** What a tool result contributes to rendering. */
export interface ToolRenderResultLike<TDetails = any> {
	content: (TextContent | ImageContent)[];
	details: TDetails;
	isError?: boolean;
}

/** The render half of a tool definition: how a tool draws its call and result without executing anything. */
export interface ToolDefinition<TParams = any, TDetails = any, TState = any> {
	renderShell?: "default" | "self";
	renderCall?: (args: any, theme: Theme, context: ToolRenderContext<TState, TParams>) => Component;
	renderResult?: (
		result: ToolRenderResultLike<TDetails>,
		options: ToolRenderResultOptions,
		theme: Theme,
		context: ToolRenderContext<TState, TParams>,
	) => Component;
}

/**
 * What a presentation needs from a tool definition. A coding-agent ToolDefinition fits the optional
 * execution fields here, so the tool definition itself can be passed as a renderer source.
 */
export interface ToolRenderers extends ToolDefinition<any, any, any> {
	name?: string;
	label?: string;
	description?: string;
	parameters?: unknown;
	execute?: unknown;
}

/** Rendering options for a custom message. */
export interface MessageRenderOptions extends KeybindingHints {
	expanded: boolean;
	/** Horizontal padding configured by the outputPad setting. */
	outputPad: number;
}

export type MessageRenderer<T = unknown> = (
	message: CustomMessage<T>,
	options: MessageRenderOptions,
	theme: Theme,
) => Component | undefined;

/** A custom session entry an extension wrote for its own display. */
export interface CustomEntry<T = unknown> {
	type: "custom";
	id: string;
	parentId: string | null;
	timestamp: string;
	customType: string;
	data?: T;
}

/** Rendering options for a custom entry. */
export interface EntryRenderOptions extends KeybindingHints {
	expanded: boolean;
}

export type EntryRenderer<T = unknown> = (
	entry: CustomEntry<T>,
	options: EntryRenderOptions,
	theme: Theme,
) => Component | undefined;
