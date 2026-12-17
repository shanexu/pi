/**
 * Draws the transcript from the folded render state: persisted entries in order, the message the stream
 * is delivering, and the tool rows that run in between. Components are created once and updated in place;
 * a state snapshot replaces the whole transcript.
 */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ImageContent, TextContent, ToolResultMessage } from "@earendil-works/pi-ai";
import type { WireEntry, WireNotice, WireToolResult } from "@earendil-works/pi-protocol";
import type { Container, TUI } from "@earendil-works/pi-tui";
import { Spacer } from "@earendil-works/pi-tui";
import type { BlobReader } from "./blobs.ts";
import { AssistantMessageComponent } from "./components/assistant-message.ts";
import { BashExecutionComponent } from "./components/bash-execution.ts";
import { BranchSummaryMessageComponent } from "./components/branch-summary-message.ts";
import { CompactionSummaryMessageComponent } from "./components/compaction-summary-message.ts";
import { CustomMessageComponent } from "./components/custom-message.ts";
import { SkillInvocationMessageComponent } from "./components/skill-invocation-message.ts";
import { ThemedText } from "./components/themed-text.ts";
import { ToolExecutionComponent } from "./components/tool-execution.ts";
import { UserMessageComponent } from "./components/user-message.ts";
import type { MarkdownTransformer } from "./render/types.ts";
import { parseSkillBlock } from "./skill-block.ts";
import type { RenderState } from "./state.ts";
import { theme } from "./theme/theme.ts";
import { withBuiltInRenderers } from "./tools/renderers/index.ts";
import type { TruncationResult } from "./tools/truncate.ts";

export interface TranscriptOptions {
	/** The container the view owns: entries, live messages and tool rows are its children in order. */
	container: Container;
	/** The TUI tool rows and bash blocks redraw through. */
	ui: TUI;
	/** The session directory relative tool arguments resolve against. */
	cwd: string;
	blobs?: BlobReader;
	outputPad?: number;
	showImages?: boolean;
	imageWidthCells?: number;
	/** Whether tool output starts expanded; defaults to collapsed, as in the interactive mode. */
	expanded?: boolean;
	hideThinkingBlock?: boolean;
	hiddenThinkingLabel?: string;
	markdownTransformers?: readonly MarkdownTransformer[];
}

/** A transcript row whose output expands and collapses. */
interface ExpandableComponent {
	setExpanded(expanded: boolean): void;
}

/** A transcript row that indents its output by the configured output padding. */
interface OutputPadComponent {
	setOutputPad(padding: number): void;
}

/** One rendered tool call: its component and the last inputs applied to it. */
interface ToolRow {
	component: ToolExecutionComponent;
	toolName: string;
	args?: unknown;
	argsComplete: boolean;
	started: boolean;
	partial?: WireToolResult;
	result?: WireToolResult;
	/** Whether a persisted tool result message already set this row's final output. */
	entryResultApplied: boolean;
}

/** What the view tracks for the message the stream is delivering. */
interface LiveMessage {
	key: string;
	message: AgentMessage;
	applied?: AgentMessage;
	partial?: boolean;
	userRendered?: boolean;
	customRendered?: boolean;
	assistant?: AssistantMessageComponent;
}

export class TranscriptView {
	private readonly container: Container;
	private readonly ui: TUI;
	private readonly blobs: BlobReader | undefined;
	private outputPad: number;
	private showImages: boolean;
	private imageWidthCells: number;
	private expanded: boolean;
	private hideThinkingBlock: boolean;
	private hiddenThinkingLabel: string;
	private readonly markdownTransformers: readonly MarkdownTransformer[];
	private cwd: string;
	private epoch = -1;
	private processedEntries = 0;
	private readonly tools = new Map<string, ToolRow>();
	private readonly expandables = new Set<ExpandableComponent>();
	private readonly padComponents = new Set<OutputPadComponent>();
	private readonly assistants = new Set<AssistantMessageComponent>();
	private cacheWarmingNotice: { component: ThemedText; total: { cost: number }; note?: string } | undefined;
	private live: LiveMessage | undefined;

	constructor(options: TranscriptOptions) {
		this.container = options.container;
		this.ui = options.ui;
		this.cwd = options.cwd;
		this.blobs = options.blobs;
		this.outputPad = options.outputPad ?? 1;
		this.showImages = options.showImages ?? true;
		this.imageWidthCells = options.imageWidthCells ?? 60;
		this.expanded = options.expanded ?? false;
		this.hideThinkingBlock = options.hideThinkingBlock ?? false;
		this.hiddenThinkingLabel = options.hiddenThinkingLabel ?? "Thinking...";
		this.markdownTransformers = options.markdownTransformers ?? [];
	}

	/** Collapses or expands every tool row and expandable message; returns whether they are now expanded. */
	toggleToolsExpanded(): boolean {
		this.expanded = !this.expanded;
		for (const component of this.expandables) component.setExpanded(this.expanded);
		return this.expanded;
	}

	/** Shows or hides thinking blocks across the transcript; returns whether they are now hidden. */
	toggleThinking(): boolean {
		this.hideThinkingBlock = !this.hideThinkingBlock;
		for (const component of this.assistants) component.setHideThinkingBlock(this.hideThinkingBlock);
		return this.hideThinkingBlock;
	}

	/** Shows or hides thinking blocks across the transcript without changing the persisted setting. */
	setHideThinkingBlock(hide: boolean): void {
		this.hideThinkingBlock = hide;
		for (const component of this.assistants) component.setHideThinkingBlock(hide);
		this.ui.requestRender();
	}

	/** Sets the label shown for collapsed thinking blocks; undefined restores the default. */
	setHiddenThinkingLabel(label: string | undefined): void {
		this.hiddenThinkingLabel = label ?? "Thinking...";
		for (const component of this.assistants) component.setHiddenThinkingLabel(this.hiddenThinkingLabel);
		this.ui.requestRender();
	}

	/** Updates output padding on every rendered row and for rows created later. */
	setOutputPad(padding: number): void {
		this.outputPad = padding;
		for (const component of this.padComponents) component.setOutputPad(padding);
		this.ui.requestRender();
	}

	/** Shows or hides images in already rendered tool rows and in rows created later. */
	setShowImages(show: boolean): void {
		this.showImages = show;
		for (const row of this.tools.values()) row.component.setShowImages(show);
		this.ui.requestRender();
	}

	/** Updates the image width in already rendered tool rows and in rows created later. */
	setImageWidthCells(width: number): void {
		this.imageWidthCells = width;
		for (const row of this.tools.values()) row.component.setImageWidthCells(width);
		this.ui.requestRender();
	}

	/** Registers a row whose expansion follows this view's state, applying the current state to it. */
	private expand<T extends ExpandableComponent>(component: T): T {
		component.setExpanded(this.expanded);
		this.expandables.add(component);
		return component;
	}

	/** Registers a row whose output padding follows this view's state, applying the current padding to it. */
	private pad<T extends OutputPadComponent>(component: T): T {
		component.setOutputPad(this.outputPad);
		this.padComponents.add(component);
		return component;
	}

	private assistant(component: AssistantMessageComponent): AssistantMessageComponent {
		this.assistants.add(component);
		return component;
	}

	/** Brings the transcript in line with the state: a new snapshot epoch rebuilds it from the entries. */
	update(state: RenderState): void {
		if (state.snapshotEpoch !== this.epoch) {
			this.reset(state);
		}
		this.cwd = state.session.session.cwd;
		this.processEntries(state);
		this.syncLive(state);
		this.syncTools(state);
	}

	private reset(state: RenderState): void {
		this.epoch = state.snapshotEpoch;
		this.container.clear();
		this.tools.clear();
		this.expandables.clear();
		this.padComponents.clear();
		this.assistants.clear();
		this.cacheWarmingNotice = undefined;
		this.live = undefined;
		this.processedEntries = 0;
	}

	private processEntries(state: RenderState): void {
		for (let index = this.processedEntries; index < state.session.entries.length; index++) {
			this.addEntry(state.session.entries[index]);
		}
		this.processedEntries = state.session.entries.length;
	}

	/** Renders one persisted entry; a message the live view already drew is adopted, not drawn twice. */
	private addEntry(entry: WireEntry): void {
		switch (entry.type) {
			case "message": {
				if (this.live !== undefined && sameMessage(this.live.message, entry.message)) {
					this.live = undefined;
					return;
				}
				this.renderMessage(entry.message, { id: entry.id, timestamp: entry.timestamp });
				return;
			}
			case "compaction": {
				this.container.addChild(new Spacer(1));
				const component = this.pad(
					new CompactionSummaryMessageComponent(
						{
							role: "compactionSummary",
							summary: entry.summary,
							tokensBefore: entry.tokensBefore,
							timestamp: Date.parse(entry.timestamp),
						},
						undefined,
						this.outputPad,
						this.markdownTransformers,
						entry.id,
						entry.timestamp,
					),
				);
				this.expand(component);
				this.container.addChild(component);
				return;
			}
			case "branch_summary": {
				this.container.addChild(new Spacer(1));
				const component = this.pad(
					new BranchSummaryMessageComponent(
						{
							role: "branchSummary",
							summary: entry.summary,
							fromId: entry.fromId,
							timestamp: Date.parse(entry.timestamp),
						},
						undefined,
						this.outputPad,
						this.markdownTransformers,
						entry.id,
						entry.timestamp,
					),
				);
				this.expand(component);
				this.container.addChild(component);
				return;
			}
			case "custom_message": {
				if (!entry.display) {
					return;
				}
				this.renderCustomMessage(
					{
						role: "custom",
						customType: entry.customType,
						content: entry.content,
						display: entry.display,
						...(entry.details === undefined ? {} : { details: entry.details }),
						timestamp: Date.parse(entry.timestamp),
					},
					undefined,
					entry.timestamp,
				);
				return;
			}
			case "custom":
				// An extension's entry renderer is a server-side function and does not cross the wire; without one the
				// interactive mode draws nothing either.
				return;
			case "notice":
				this.addNotice(entry.notice);
				return;
			case "thinking_level_change":
			case "model_change":
				return;
		}
	}

	private addNotice(notice: WireNotice): void {
		if (notice.kind === "cache_warm") {
			// Back-to-back warms collapse into one line with the cumulative cost, as in the interactive mode.
			const previous = this.cacheWarmingNotice;
			if (previous && this.container.children.at(-1) === previous.component && previous.note === notice.note) {
				previous.total.cost += notice.cost;
				previous.component.invalidate();
				this.ui.requestRender();
				return;
			}
			const total = { cost: notice.cost };
			const note = notice.note;
			const component = new ThemedText(() => theme.fg("dim", formatCacheWarmingUsage(total.cost, note)), 1, 0);
			this.cacheWarmingNotice = { component, total, ...(note === undefined ? {} : { note }) };
			this.container.addChild(new Spacer(1));
			this.container.addChild(component);
			return;
		}
		this.container.addChild(new Spacer(1));
		this.container.addChild(new ThemedText(() => theme.fg("warning", notice.text), 1, 0));
	}

	/** Draws one message by role; tool results update the row of the call they answer. */
	private renderMessage(message: AgentMessage, meta?: { id?: string; timestamp?: string }): void {
		switch (message.role) {
			case "bashExecution": {
				const component = this.pad(
					new BashExecutionComponent(message.command, this.ui, message.excludeFromContext, this.outputPad),
				);
				if (message.output) {
					component.appendOutput(message.output);
				}
				component.setComplete(
					message.exitCode,
					message.cancelled,
					message.truncated ? ({ truncated: true } as TruncationResult) : undefined,
					message.fullOutputPath,
					message.fullOutputError,
				);
				this.expand(component);
				this.container.addChild(component);
				return;
			}
			case "custom": {
				if (message.display) {
					this.renderCustomMessage(message, meta?.id, meta?.timestamp);
				}
				return;
			}
			case "compactionSummary": {
				this.container.addChild(new Spacer(1));
				const component = this.pad(
					new CompactionSummaryMessageComponent(
						message,
						undefined,
						this.outputPad,
						this.markdownTransformers,
						meta?.id,
						meta?.timestamp,
					),
				);
				this.expand(component);
				this.container.addChild(component);
				return;
			}
			case "branchSummary": {
				this.container.addChild(new Spacer(1));
				const component = this.pad(
					new BranchSummaryMessageComponent(
						message,
						undefined,
						this.outputPad,
						this.markdownTransformers,
						meta?.id,
						meta?.timestamp,
					),
				);
				this.expand(component);
				this.container.addChild(component);
				return;
			}
			case "system":
				return;
			case "user": {
				this.renderUserMessage(userText(message.content), meta);
				return;
			}
			case "assistant": {
				const component = this.assistant(
					this.pad(
						new AssistantMessageComponent(
							message,
							this.hideThinkingBlock,
							undefined,
							this.hiddenThinkingLabel,
							this.outputPad,
							this.markdownTransformers,
							meta?.id,
							meta?.timestamp,
						),
					),
				);
				this.container.addChild(component);
				const errorText = assistantErrorText(message);
				for (const content of message.content) {
					if (content.type !== "toolCall") {
						continue;
					}
					const row = this.ensureTool(content.name, content.id, content.arguments);
					if (errorText !== undefined && row.result === undefined) {
						row.result = errorResult();
						row.component.updateResult({ content: [{ type: "text", text: errorText }], isError: true });
					}
				}
				return;
			}
			case "toolResult": {
				this.applyToolResultEntry(message);
				return;
			}
			default: {
				const _exhaustive: never = message;
				throw new Error(`unhandled message: ${JSON.stringify(_exhaustive)}`);
			}
		}
	}

	private renderUserMessage(text: string, meta?: { id?: string; timestamp?: string }): void {
		if (!text) {
			return;
		}
		if (this.container.children.length > 0) {
			this.container.addChild(new Spacer(1));
		}
		const skillBlock = parseSkillBlock(text);
		if (skillBlock === null) {
			this.container.addChild(
				this.pad(
					new UserMessageComponent(
						text,
						undefined,
						this.outputPad,
						this.markdownTransformers,
						meta?.id,
						meta?.timestamp,
					),
				),
			);
			return;
		}
		const component = this.pad(
			new SkillInvocationMessageComponent(
				skillBlock,
				undefined,
				this.outputPad,
				this.markdownTransformers,
				meta?.id,
				meta?.timestamp,
			),
		);
		this.expand(component);
		this.container.addChild(component);
		if (skillBlock.userMessage) {
			this.container.addChild(new Spacer(1));
			this.container.addChild(
				this.pad(
					new UserMessageComponent(
						skillBlock.userMessage,
						undefined,
						this.outputPad,
						this.markdownTransformers,
						meta?.id,
						meta?.timestamp,
					),
				),
			);
		}
	}

	private renderCustomMessage(
		message: Extract<AgentMessage, { role: "custom" }>,
		id?: string,
		timestamp?: string,
	): void {
		const component = this.pad(
			new CustomMessageComponent(
				message,
				undefined,
				undefined,
				this.outputPad,
				this.markdownTransformers,
				id,
				timestamp,
			),
		);
		this.expand(component);
		this.container.addChild(component);
	}

	/** Applies a finished tool's result message to the row of its call. */
	private applyToolResultEntry(message: ToolResultMessage): void {
		const row = this.tools.get(message.toolCallId);
		if (row === undefined || row.entryResultApplied) {
			return;
		}
		row.entryResultApplied = true;
		row.component.updateResult({
			content: this.resolveContent(message.content),
			details: message.details,
			isError: message.isError,
		});
	}

	/** Creates the component for a tool call once and registers it on the container. */
	private ensureTool(toolName: string, toolCallId: string, args?: unknown): ToolRow {
		const existing = this.tools.get(toolCallId);
		if (existing !== undefined) {
			return existing;
		}
		const component = this.pad(
			new ToolExecutionComponent(
				toolName,
				toolCallId,
				args,
				{
					showImages: this.showImages,
					imageWidthCells: this.imageWidthCells,
					outputPad: this.outputPad,
				},
				// The interactive mode renders a tool without a renderer through the same fallback inside the Box shell,
				// which collapses its arguments to one line; an undefined definition would draw a JSON block instead.
				withBuiltInRenderers(toolName, {}),
				this.ui,
				this.cwd,
			),
		);
		this.expand(component);
		this.container.addChild(component);
		const row: ToolRow = {
			component,
			toolName,
			args,
			argsComplete: false,
			started: false,
			entryResultApplied: false,
		};
		this.tools.set(toolCallId, row);
		return row;
	}

	/** Draws or updates the message the stream is delivering. */
	private syncLive(state: RenderState): void {
		const message = state.live;
		if (message === undefined) {
			this.live = undefined;
			return;
		}
		const key = `${message.role}:${message.timestamp}`;
		if (this.live?.key !== key) {
			this.live = { key, message };
		}
		const live = this.live;
		live.message = message;
		switch (message.role) {
			case "user": {
				if (live.userRendered !== true) {
					live.userRendered = true;
					this.renderUserMessage(userText(message.content));
				}
				return;
			}
			case "custom": {
				if (live.customRendered !== true) {
					live.customRendered = true;
					if (message.display) {
						this.renderCustomMessage(message);
					}
				}
				return;
			}
			case "assistant": {
				if (live.assistant === undefined) {
					live.assistant = this.assistant(
						this.pad(
							new AssistantMessageComponent(
								undefined,
								this.hideThinkingBlock,
								undefined,
								this.hiddenThinkingLabel,
								this.outputPad,
								this.markdownTransformers,
							),
						),
					);
					this.container.addChild(live.assistant);
				}
				const partial = !state.liveFinalized;
				if (live.applied !== message || live.partial !== partial) {
					live.applied = message;
					live.partial = partial;
					live.assistant.updateContent(message, partial);
				}
				this.syncLiveToolCalls(message, state);
				return;
			}
			default:
				return;
		}
	}

	/** Adds tool call rows as a streaming assistant message produces them, or updates their arguments. */
	private syncLiveToolCalls(message: AssistantMessage, state: RenderState): void {
		const errorText = state.liveFinalized && isErrorStop(message) ? assistantErrorText(message) : undefined;
		for (const content of message.content) {
			if (content.type !== "toolCall") {
				continue;
			}
			const row = this.ensureTool(content.name, content.id, content.arguments);
			if (row.args !== content.arguments) {
				row.args = content.arguments;
				row.component.updateArgs(content.arguments);
			}
			if (state.liveFinalized) {
				if (!row.argsComplete) {
					row.argsComplete = true;
					row.component.setArgsComplete();
				}
				if (errorText !== undefined && row.result === undefined) {
					row.result = errorResult();
					row.component.updateResult({ content: [{ type: "text", text: errorText }], isError: true });
				}
			}
		}
	}

	/** Advances in-flight and finished tool rows from the tool events the state carries. */
	private syncTools(state: RenderState): void {
		for (const tool of state.tools.values()) {
			const row = this.ensureTool(tool.toolName, tool.toolCallId, tool.args);
			if (tool.args !== undefined && row.args !== tool.args) {
				row.args = tool.args;
				row.component.updateArgs(tool.args);
			}
			if (!tool.done) {
				if (!row.argsComplete) {
					row.argsComplete = true;
					row.component.setArgsComplete();
				}
				if (!row.started) {
					row.started = true;
					row.component.markExecutionStarted();
				}
				if (tool.partialResult !== undefined && row.partial !== tool.partialResult) {
					row.partial = tool.partialResult;
					row.component.updateResult({ ...this.resolveResult(tool.partialResult), isError: false }, true);
				}
				continue;
			}
			if (tool.result !== undefined && row.result !== tool.result) {
				row.result = tool.result;
				row.component.updateResult({
					...this.resolveResult(tool.result),
					isError: tool.result.isError ?? false,
				});
			}
		}
	}

	private resolveResult(result: WireToolResult): {
		content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
		details?: unknown;
		durationMs?: number;
	} {
		return {
			content: this.resolveContent(result.content),
			...(result.details === undefined ? {} : { details: result.details }),
			...(result.durationMs === undefined ? {} : { durationMs: result.durationMs }),
		};
	}

	/** Replaces blob references in image blocks with the bytes their files hold. */
	private resolveContent(
		content: string | readonly (TextContent | ImageContent)[] | undefined,
	): Array<{ type: string; text?: string; data?: string; mimeType?: string }> {
		if (typeof content === "string") {
			return [{ type: "text", text: content }];
		}
		if (content === undefined) {
			return [];
		}
		const blocks = this.blobs === undefined ? content : this.blobs.resolveContent(content);
		return blocks.map((block) =>
			block.type === "text"
				? { type: "text", text: block.text }
				: { type: "image", data: block.data, mimeType: block.mimeType },
		);
	}
}

/** Whether two messages are the same one across the wire: role and start timestamp survive serialization. */
function sameMessage(first: AgentMessage, second: AgentMessage): boolean {
	return first.role === second.role && first.timestamp === second.timestamp;
}

/** The text blocks of a user or custom message, joined the way the interactive mode joins them. */
function userText(content: string | readonly (TextContent | ImageContent)[]): string {
	if (typeof content === "string") {
		return content;
	}
	return content
		.filter((block): block is TextContent => block.type === "text")
		.map((block) => block.text)
		.join("");
}

/** Whether a finished assistant message ended on an error or an abort. */
function isErrorStop(message: AssistantMessage): boolean {
	return message.stopReason === "aborted" || message.stopReason === "error";
}

/** The line the interactive mode prints for a tool call whose assistant message failed. */
function assistantErrorText(message: AssistantMessage): string | undefined {
	if (message.stopReason === "aborted") {
		return "Operation aborted";
	}
	if (message.stopReason === "error") {
		return message.errorMessage || "Error";
	}
	return undefined;
}

/** Stands in for the result of a call whose turn failed before the tool ever ran. */
function errorResult(): WireToolResult {
	return { content: [], isError: true };
}

function formatCacheWarmingUsage(totalCost: number, note?: string): string {
	const noteText = note ? ` (${note})` : "";
	const cost = totalCost.toFixed(6).replace(/(\.\d{3}\d*?)0+$/, "$1");
	return `Cache warmed${noteText}: $${cost}`;
}
