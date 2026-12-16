/**
 * Tracks the part of a turn that is still running.
 *
 * A client may attach in the middle of a turn. The snapshot carries the entries written so far;
 * this tracker carries what has not reached the transcript yet: the partial assistant message and
 * the output of tools that are still executing.
 */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { InFlightState, InFlightTool, WireToolResult } from "@earendil-works/pi-protocol";
import type { AgentSessionEvent } from "../../core/agent-session.ts";

/** The text of a tool result: its text blocks joined, images skipped. The event types carry it as `any`. */
export function textFromToolResult(result: unknown): string {
	if (typeof result !== "object" || result === null || !("content" in result)) return "";
	const content = result.content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (typeof block !== "object" || block === null) continue;
		if (!("type" in block) || block.type !== "text") continue;
		if ("text" in block && typeof block.text === "string") parts.push(block.text);
	}
	return parts.join("");
}

/** The index of the last content block; extension messages may carry something else as content. */
function lastContentIndex(message: AgentMessage): number {
	if (!("content" in message)) return 0;
	const content = message.content;
	return Array.isArray(content) ? Math.max(0, content.length - 1) : 0;
}

export class InFlightTracker {
	private partial: AgentMessage | undefined;
	private contentIndex = 0;
	private readonly tools = new Map<string, InFlightTool>();

	/** Records the events that change what a fresh attach would have to render. */
	observe(event: AgentSessionEvent): void {
		switch (event.type) {
			case "message_start":
			case "message_update":
				this.partial = event.message;
				this.contentIndex = lastContentIndex(event.message);
				break;
			case "tool_execution_start":
				this.tools.set(event.toolCallId, {
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					args: event.args,
					text: "",
				});
				break;
			case "tool_execution_update":
				// An update can arrive without a preceding start when a client attached mid-tool.
				this.tools.set(event.toolCallId, {
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					args: event.args,
					// The agent loop types a partial result as any; renderers expect content plus details.
					partialResult: event.partialResult as WireToolResult | undefined,
					text: textFromToolResult(event.partialResult),
				});
				break;
			case "tool_execution_end":
				this.tools.delete(event.toolCallId);
				break;
			case "message_end":
			case "agent_settled":
				this.clear();
				break;
			default:
				break;
		}
	}

	/** The in-flight state, or undefined when nothing is partial. */
	toState(): InFlightState | undefined {
		if (!this.partial && this.tools.size === 0) return undefined;
		return {
			...(this.partial ? { message: this.partial } : {}),
			contentIndex: this.contentIndex,
			tools: [...this.tools.values()],
		};
	}

	private clear(): void {
		this.partial = undefined;
		this.contentIndex = 0;
		this.tools.clear();
	}
}
