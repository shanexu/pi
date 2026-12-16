/**
 * The reducer against hand-built records and one recorded turn: what the transcript shows after each.
 */
import { readFileSync } from "node:fs";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ServerRecord, SessionState } from "@earendil-works/pi-protocol";
import { describe, expect, it } from "vitest";
import { applyServerRecord, stateFromSnapshot } from "../src/state.ts";

const USER: AgentMessage = { role: "user", content: "list the files", timestamp: 1_700_000_000_000 };

/** An assistant message as the server sends it mid-stream: same identity, growing text. */
function assistant(text: string, timestamp = 1_700_000_001_000): AgentMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "openai-completions",
		provider: "faux",
		model: "faux",
		usage: {
			input: 10,
			output: 5,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 15,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp,
	};
}

/** A snapshot of a session whose assistant message is streaming one tool call. */
function snapshot(overrides: Partial<SessionState> = {}): SessionState {
	return {
		session: { id: "s1", cwd: "/work" },
		thinkingLevel: "off",
		entries: [{ id: "e1", parentId: null, timestamp: "2026-12-15T00:00:00.000Z", type: "message", message: USER }],
		queue: { steering: [], followUp: [] },
		isStreaming: true,
		inFlight: { contentIndex: 0, tools: [{ toolCallId: "t1", toolName: "bash", text: "$ ls" }] },
		...overrides,
	};
}

describe("stateFromSnapshot", () => {
	it("takes the transcript from the message entries and the running tools from inFlight", () => {
		const state = stateFromSnapshot(snapshot());
		expect(state.messages).toEqual([USER]);
		expect([...state.tools.values()]).toEqual([{ toolCallId: "t1", toolName: "bash", text: "$ ls", done: false }]);
		expect(state.queue).toEqual({ steering: [], followUp: [] });
		expect(state.lastSeq).toBe(0);
	});
});

describe("applyServerRecord", () => {
	it("replaces the streaming message instead of appending one per delta", () => {
		let state = applyServerRecord(stateFromSnapshot(snapshot()), {
			type: "state_snapshot",
			seq: 2,
			state: snapshot(),
		});
		state = applyServerRecord(state, {
			type: "event",
			seq: 3,
			event: { type: "message_start", message: assistant("") },
		});
		state = applyServerRecord(state, {
			type: "event",
			seq: 4,
			event: {
				type: "message_update",
				message: assistant("Hel"),
				assistantMessageEvent: {
					type: "text_delta",
					contentIndex: 0,
					delta: "Hel",
					partial: assistant("Hel") as never,
				},
			},
		});
		state = applyServerRecord(state, {
			type: "event",
			seq: 5,
			event: { type: "message_end", message: assistant("Hello") },
		});
		expect(state.messages).toHaveLength(2);
		expect(state.messages[1]).toEqual(assistant("Hello"));
	});

	it("finalizes a tool row that was already running in the snapshot", () => {
		let state = applyServerRecord(stateFromSnapshot(snapshot()), {
			type: "state_snapshot",
			seq: 2,
			state: snapshot(),
		});
		state = applyServerRecord(state, {
			type: "event",
			seq: 3,
			event: {
				type: "tool_execution_update",
				toolCallId: "t1",
				toolName: "bash",
				args: {},
				partialResult: { content: [{ type: "text", text: "a.txt" }] },
			},
		});
		state = applyServerRecord(state, {
			type: "event",
			seq: 4,
			event: {
				type: "tool_execution_end",
				toolCallId: "t1",
				toolName: "bash",
				result: { content: [{ type: "text", text: "a.txt\nb.txt" }] },
				isError: false,
			},
		});
		expect(state.tools.get("t1")).toEqual({
			toolCallId: "t1",
			toolName: "bash",
			text: "a.txt\nb.txt",
			done: true,
			args: {},
			partialResult: { content: [{ type: "text", text: "a.txt" }] },
			result: { content: [{ type: "text", text: "a.txt\nb.txt" }], isError: false },
		});
	});

	it("does not append the message the stream already delivered as a persisted entry", () => {
		let state = applyServerRecord(stateFromSnapshot(snapshot()), {
			type: "state_snapshot",
			seq: 2,
			state: snapshot(),
		});
		state = applyServerRecord(state, {
			type: "event",
			seq: 3,
			event: { type: "message_start", message: assistant("") },
		});
		state = applyServerRecord(state, {
			type: "event",
			seq: 4,
			event: { type: "message_end", message: assistant("Hello") },
		});
		state = applyServerRecord(state, {
			type: "event",
			seq: 5,
			event: {
				type: "entry_appended",
				entry: {
					id: "e2",
					parentId: "e1",
					timestamp: "2026-12-15T00:00:01.000Z",
					type: "message",
					message: assistant("Hello"),
				},
			},
		});
		expect(state.messages).toHaveLength(2);
		expect(state.session.entries).toHaveLength(2);
	});

	it("rejects a hole in the sequence instead of shifting the transcript", () => {
		const state = applyServerRecord(stateFromSnapshot(snapshot()), {
			type: "state_snapshot",
			seq: 2,
			state: snapshot(),
		});
		expect(() => applyServerRecord(state, { type: "event", seq: 4, event: { type: "agent_start" } })).toThrow(
			"event 4 arrived after 2: gap in the stream",
		);
	});
});

describe("model changes", () => {
	it("updates the session's model when a model_change entry lands", () => {
		let state = applyServerRecord(stateFromSnapshot(snapshot()), {
			type: "state_snapshot",
			seq: 1,
			state: snapshot(),
		});
		state = applyServerRecord(state, {
			type: "event",
			seq: 2,
			event: {
				type: "entry_appended",
				entry: {
					id: "e2",
					parentId: "e1",
					timestamp: "2026-12-15T00:00:01.000Z",
					type: "model_change",
					provider: "faux",
					modelId: "faux-2",
				},
			},
		});
		expect(state.session.model).toEqual({ provider: "faux", id: "faux-2" });
	});
});

describe("activity indicator", () => {
	function apply(state: ReturnType<typeof stateFromSnapshot>, event: Parameters<typeof applyServerRecord>[1]) {
		return applyServerRecord(state, event);
	}

	it("shows working from turn start until agent_end", () => {
		let state = stateFromSnapshot(snapshot());
		state = apply(state, { type: "event", seq: 1, event: { type: "turn_start" } });
		expect(state.indicator).toEqual({ kind: "working" });
		state = apply(state, { type: "event", seq: 2, event: { type: "agent_end", messages: [], willRetry: false } });
		expect(state.indicator).toBeUndefined();
	});

	it("shows compaction, retry and branch summary in turn", () => {
		let state = stateFromSnapshot(snapshot());
		state = apply(state, {
			type: "event",
			seq: 1,
			event: { type: "compaction_start", reason: "threshold" },
		});
		expect(state.indicator).toEqual({ kind: "compaction", reason: "threshold" });
		state = apply(state, {
			type: "event",
			seq: 2,
			event: { type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: "busy" },
		});
		expect(state.indicator).toEqual({ kind: "retry", attempt: 1, maxAttempts: 3, delayMs: 2000 });
		state = apply(state, {
			type: "event",
			seq: 3,
			event: { type: "auto_retry_end", success: false, attempt: 1, finalError: "busy" },
		});
		expect(state.indicator).toBeUndefined();
		state = apply(state, {
			type: "event",
			seq: 4,
			event: { type: "summarization_retry_attempt_start", source: "branchSummary" },
		});
		expect(state.indicator).toEqual({ kind: "branch_summary" });
	});

	it("keeps a retry indicator when an unrelated compaction ends", () => {
		let state = stateFromSnapshot(snapshot());
		state = apply(state, {
			type: "event",
			seq: 1,
			event: { type: "auto_retry_start", attempt: 1, maxAttempts: 2, delayMs: 1000, errorMessage: "busy" },
		});
		state = apply(state, {
			type: "event",
			seq: 2,
			event: { type: "compaction_end", reason: "manual", result: undefined, aborted: true, willRetry: false },
		});
		expect(state.indicator).toMatchObject({ kind: "retry" });
	});
});

describe("fixture replay", () => {
	it("reaches the recorded tail after one turn", () => {
		const lines = readFileSync(new URL("./fixtures/turn.jsonl", import.meta.url), "utf8")
			.split("\n")
			.filter((line) => line.length > 0);
		let state = stateFromSnapshot(snapshot());
		for (const line of lines) {
			state = applyServerRecord(state, JSON.parse(line) as ServerRecord);
		}
		expect(state.lastSeq).toBe(9);
		expect(state.session.isStreaming).toBe(false);
		expect(state.messages).toHaveLength(2);
		expect(state.messages[1]).toEqual(assistant("Hello"));
		expect(state.tools.get("t1")).toEqual({
			toolCallId: "t1",
			toolName: "bash",
			text: "a.txt\nb.txt\nc.txt",
			done: true,
			args: { command: "ls" },
			partialResult: { content: [{ type: "text", text: "a.txt\nb.txt" }] },
			result: { content: [{ type: "text", text: "a.txt\nb.txt\nc.txt" }], isError: false, durationMs: 12 },
		});
		expect(state.session.entries).toHaveLength(2);
	});
});
