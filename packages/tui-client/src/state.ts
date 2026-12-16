/**
 * Folds the server's records into the state a renderer draws: the snapshot as it arrives, then one
 * event at a time, rejecting holes so a missing event never silently shifts the transcript.
 */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type {
	CompactionReason,
	ServerRecord,
	SessionEvent,
	SessionState,
	WireEntry,
	WireToolResult,
} from "@earendil-works/pi-protocol";

/** A tool row the transcript shows while it runs, and after it finishes. */
export interface RenderTool {
	toolCallId: string;
	toolName: string;
	text: string;
	done: boolean;
	/** The validated call arguments once the tool started. */
	args?: unknown;
	/** The latest partial output while the tool runs. */
	partialResult?: WireToolResult;
	/** The final output a `tool_execution_end` carried. */
	result?: WireToolResult;
}

/** The spinner row the editor border shows, one activity at a time the way the interactive mode does. */
export type RenderIndicator =
	| { kind: "working" }
	| { kind: "retry"; attempt: number; maxAttempts: number; delayMs: number }
	| { kind: "compaction"; reason: CompactionReason }
	| { kind: "branch_summary" };

/** Everything a renderer needs besides the theme. */
export interface RenderState {
	session: SessionState;
	messages: AgentMessage[];
	/** The message the stream is delivering; cleared when its entry persists it. */
	live?: AgentMessage;
	/** Whether the live message has ended rather than still streaming. */
	liveFinalized: boolean;
	tools: Map<string, RenderTool>;
	queue: { steering: string[]; followUp: string[] };
	indicator?: RenderIndicator;
	lastSeq: number;
	/** Counts snapshots; a change means the transcript must be rebuilt from scratch. */
	snapshotEpoch: number;
}

/** Starts from a snapshot: the transcript is the message entries in order, tools are its in-flight rows. */
export function stateFromSnapshot(state: SessionState): RenderState {
	const tools = new Map<string, RenderTool>();
	for (const tool of state.inFlight?.tools ?? []) {
		tools.set(tool.toolCallId, {
			toolCallId: tool.toolCallId,
			toolName: tool.toolName,
			text: tool.text,
			done: false,
			...(tool.args === undefined ? {} : { args: tool.args }),
			...(tool.partialResult === undefined ? {} : { partialResult: tool.partialResult }),
		});
	}
	return {
		session: state,
		messages: state.entries.flatMap((entry) => (entry.type === "message" ? [entry.message] : [])),
		...(state.inFlight?.message === undefined ? {} : { live: state.inFlight.message }),
		liveFinalized: false,
		tools,
		queue: { steering: [...state.queue.steering], followUp: [...state.queue.followUp] },
		lastSeq: 0,
		snapshotEpoch: 0,
	};
}

/** Applies one server record; a snapshot replaces the state, an event advances it, a gap throws. */
export function applyServerRecord(state: RenderState, record: ServerRecord): RenderState {
	if (record.type === "state_snapshot") {
		return { ...stateFromSnapshot(record.state), lastSeq: record.seq, snapshotEpoch: state.snapshotEpoch + 1 };
	}
	const seq = "seq" in record ? record.seq : undefined;
	if (seq === undefined) {
		return state;
	}
	const expected = state.lastSeq + 1;
	if (seq !== expected) {
		throw new Error(`event ${seq} arrived after ${state.lastSeq}: gap in the stream`);
	}
	if (record.type !== "event") {
		// Welcome, responses, extension traffic and the closing bye carry a sequence number but no state.
		return { ...state, lastSeq: seq };
	}
	return { ...applySessionEvent(state, record.event), lastSeq: seq };
}

/** Applies one session event to the render state. */
function applySessionEvent(state: RenderState, event: SessionEvent): RenderState {
	switch (event.type) {
		case "agent_start":
			return withStreaming(state, true);
		case "turn_start":
			return { ...state, indicator: { kind: "working" } };
		case "agent_end":
			return withIndicator(withStreaming(state, false), clearedIndicator(state.indicator, "working"));
		case "agent_settled":
			return withStreaming(state, false);
		case "message_start":
			return {
				...state,
				messages: [...state.messages, event.message],
				live: event.message,
				liveFinalized: false,
				session: { ...state.session, isStreaming: true },
			};
		case "message_update": {
			const messages = replaceLastMessage(state.messages, event.message);
			return {
				...state,
				messages,
				live: event.message,
				liveFinalized: false,
				session: { ...state.session, isStreaming: true },
			};
		}
		case "message_end": {
			const messages = replaceLastMessage(state.messages, event.message);
			const { inFlight: _inFlight, ...session } = state.session;
			return {
				...state,
				messages,
				live: event.message,
				liveFinalized: true,
				session: { ...session, isStreaming: true },
			};
		}
		case "tool_execution_start": {
			const existing = state.tools.get(event.toolCallId);
			return withTool(state, {
				...existing,
				toolCallId: event.toolCallId,
				toolName: event.toolName,
				args: event.args,
				text: existing?.text ?? "",
				done: false,
			});
		}
		case "tool_execution_update": {
			const existing = state.tools.get(event.toolCallId);
			// The agent loop types a partial result as any; renderers expect content plus details.
			const partialResult = event.partialResult as WireToolResult | undefined;
			return withTool(state, {
				...existing,
				toolCallId: event.toolCallId,
				toolName: event.toolName,
				args: event.args,
				...(partialResult === undefined ? {} : { partialResult }),
				text: resultText(event.partialResult, existing?.text ?? ""),
				done: false,
			});
		}
		case "tool_execution_end": {
			const existing = state.tools.get(event.toolCallId);
			return withTool(state, {
				...existing,
				toolCallId: event.toolCallId,
				toolName: event.toolName,
				result: {
					content: Array.isArray(event.result?.content) ? event.result.content : [],
					...(event.result?.details === undefined ? {} : { details: event.result.details }),
					isError: event.isError,
					...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
				},
				text: resultText(event.result, existing?.text ?? ""),
				done: true,
			});
		}
		case "queue_update":
			return { ...state, queue: { steering: [...event.steering], followUp: [...event.followUp] } };
		case "entry_appended":
			return appendEntry(state, event.entry);
		case "session_info_changed":
			return { ...state, session: { ...state.session, session: { ...state.session.session, name: event.name } } };
		case "thinking_level_changed":
			return { ...state, session: { ...state.session, thinkingLevel: event.level } };
		case "compaction_start":
			return { ...state, indicator: { kind: "compaction", reason: event.reason } };
		case "compaction_end":
			return withIndicator(state, clearedIndicator(state.indicator, "compaction"));
		case "auto_retry_start":
		case "summarization_retry_scheduled":
			return {
				...state,
				indicator: {
					kind: "retry",
					attempt: event.attempt,
					maxAttempts: event.maxAttempts,
					delayMs: event.delayMs,
				},
			};
		case "auto_retry_end":
			return withIndicator(state, clearedIndicator(state.indicator, "retry"));
		case "summarization_retry_attempt_start":
			return {
				...state,
				indicator:
					event.source === "branchSummary"
						? { kind: "branch_summary" }
						: { kind: "compaction", reason: event.reason },
			};
		case "summarization_retry_finished":
			return withIndicator(state, clearedIndicator(state.indicator, "retry"));
		default:
			return state;
	}
}

/** Replaces the message a streaming update belongs to; the transcript tail is that message. */
function replaceLastMessage(messages: AgentMessage[], message: AgentMessage): AgentMessage[] {
	if (messages.length === 0) {
		return [message];
	}
	return [...messages.slice(0, -1), message];
}

/** Adds or replaces one tool row without touching the others. */
function withTool(state: RenderState, tool: RenderTool): RenderState {
	const tools = new Map(state.tools);
	tools.set(tool.toolCallId, tool);
	return { ...state, tools };
}

/** Replaces the indicator unless it has the given kind, in which case the indicator stays as it is. */
function clearedIndicator(
	indicator: RenderIndicator | undefined,
	kind: RenderIndicator["kind"],
): RenderIndicator | undefined {
	return indicator?.kind === kind ? undefined : indicator;
}

/** Stores the indicator; an unchanged one keeps the note that nothing moved. */
function withIndicator(state: RenderState, indicator: RenderIndicator | undefined): RenderState {
	return state.indicator === indicator ? state : { ...state, indicator };
}

/** Keeps the streaming flag and the entries in step with the session they describe. */
function withStreaming(state: RenderState, isStreaming: boolean): RenderState {
	if (state.session.isStreaming === isStreaming) {
		return state;
	}
	return { ...state, session: { ...state.session, isStreaming } };
}

/**
 * Appends an entry and, for messages, the transcript message it carries. A message the stream already
 * delivered arrives again as the entry it persisted; the role and start timestamp identify it.
 */
function appendEntry(state: RenderState, entry: WireEntry): RenderState {
	const known = entry.type === "message" && isLastMessage(state.messages, entry.message);
	const persistedLive =
		entry.type === "message" && state.live !== undefined && isLastMessage([state.live], entry.message);
	const model = entry.type === "model_change" ? { provider: entry.provider, id: entry.modelId } : state.session.model;
	const next: RenderState = {
		...state,
		session: {
			...state.session,
			...(model === undefined ? {} : { model }),
			entries: [...state.session.entries, entry],
		},
		messages: entry.type === "message" && !known ? [...state.messages, entry.message] : state.messages,
	};
	if (persistedLive) {
		delete next.live;
		next.liveFinalized = false;
	}
	return next;
}

/** Whether the transcript already ends with this message, judged by what survives the wire. */
function isLastMessage(messages: AgentMessage[], message: AgentMessage): boolean {
	const last = messages.at(-1);
	return last !== undefined && last.role === message.role && last.timestamp === message.timestamp;
}

/** The text a tool result contributes: its text blocks, else a generated summary. */
function resultText(result: unknown, fallback: string): string {
	if (result === undefined || result === null) {
		return fallback;
	}
	if (typeof result === "string") {
		return result;
	}
	const content = (result as { content?: unknown }).content;
	if (!Array.isArray(content)) {
		return fallback;
	}
	const parts: string[] = [];
	for (const block of content) {
		if (block !== null && typeof block === "object" && (block as { type?: string }).type === "text") {
			const text = (block as { text?: unknown }).text;
			if (typeof text === "string") {
				parts.push(text);
			}
		}
	}
	return parts.length > 0 ? parts.join("\n") : fallback;
}
