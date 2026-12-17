/**
 * The transcript view: entries and tool rows render like the interactive mode, updates land on the
 * component they belong to, and a new snapshot replaces the transcript.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { ServerRecord, SessionState, WireNotice } from "@earendil-works/pi-protocol";
import { Container } from "@earendil-works/pi-tui";
import { afterEach, describe, expect, it } from "vitest";
import { BlobReader } from "../src/blobs.ts";
import { applyServerRecord, stateFromSnapshot } from "../src/state.ts";
import { initTheme } from "../src/theme/theme.ts";
import { TranscriptView } from "../src/transcript.ts";

initTheme(undefined, false);

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ui = { requestRender: () => {} } as never;

function user(text: string, timestamp = 1): AgentMessage {
	return { role: "user", content: text, timestamp };
}

function assistant(content: AssistantMessage["content"], timestamp = 2): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: "openai-completions",
		provider: "faux",
		model: "faux",
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp,
	};
}

function snapshot(entries: SessionState["entries"], overrides: Partial<SessionState> = {}): SessionState {
	return {
		session: { id: "s1", cwd: "/work" },
		thinkingLevel: "off",
		entries,
		queue: { steering: [], followUp: [] },
		isStreaming: false,
		...overrides,
	};
}

function newView(): { container: Container; view: TranscriptView; rendered: () => string } {
	const container = new Container();
	const view = new TranscriptView({ container, ui, cwd: "/work" });
	return { container, view, rendered: () => container.render(120).join("\n") };
}

describe("TranscriptView", () => {
	it("renders every persisted entry kind a client draws", () => {
		const { view, rendered } = newView();
		const entries: SessionState["entries"] = [
			{
				id: "e1",
				parentId: null,
				timestamp: "2026-12-16T00:00:00.000Z",
				type: "message",
				message: user("list files"),
			},
			{
				id: "e2",
				parentId: "e1",
				timestamp: "2026-12-16T00:00:01.000Z",
				type: "message",
				message: assistant([
					{ type: "text", text: "Sure thing" },
					{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "ls" } },
				]),
			},
			{
				id: "e3",
				parentId: "e2",
				timestamp: "2026-12-16T00:00:02.000Z",
				type: "message",
				message: {
					role: "toolResult",
					toolCallId: "t1",
					toolName: "bash",
					content: [{ type: "text", text: "alpha.txt" }],
					isError: false,
					timestamp: 3,
				} satisfies ToolResultMessage,
			},
			{
				id: "e4",
				parentId: "e3",
				timestamp: "2026-12-16T00:00:03.000Z",
				type: "message",
				message: {
					role: "bashExecution",
					command: "!echo hi",
					output: "hi\n",
					exitCode: 0,
					cancelled: false,
					truncated: false,
					timestamp: 4,
				},
			},
			{
				id: "e5",
				parentId: "e4",
				timestamp: "2026-12-16T00:00:04.000Z",
				type: "compaction",
				summary: "Compacted summary text",
				tokensBefore: 5000,
			},
			{
				id: "e6",
				parentId: "e5",
				timestamp: "2026-12-16T00:00:05.000Z",
				type: "branch_summary",
				fromId: "e4",
				summary: "Branch summary text",
			},
			{
				id: "e7",
				parentId: "e6",
				timestamp: "2026-12-16T00:00:06.000Z",
				type: "message",
				message: {
					role: "custom",
					customType: "note",
					content: "message custom body",
					display: true,
					timestamp: 7,
				},
			},
			{
				id: "e8",
				parentId: "e7",
				timestamp: "2026-12-16T00:00:07.000Z",
				type: "custom_message",
				customType: "note",
				content: "entry custom body",
				display: true,
			},
			{
				id: "e9",
				parentId: "e8",
				timestamp: "2026-12-16T00:00:08.000Z",
				type: "custom",
				customType: "hidden-extension-entry",
				data: { skip: true },
			},
			{
				id: "e10",
				parentId: "e9",
				timestamp: "2026-12-16T00:00:09.000Z",
				type: "message",
				message: user('<skill name="demo" location="skills/demo.md">\nSkill body\n</skill>\n\nDo it', 10),
			},
		];

		view.update(stateFromSnapshot(snapshot(entries)));
		const output = rendered();
		expect(output).toContain("list files");
		expect(output).toContain("Sure thing");
		expect(output).toContain("alpha.txt");
		expect(output).toContain("echo hi");
		expect(output).toContain("[compaction]");
		expect(output).toContain("[branch]");
		expect(output).toContain("message custom body");
		expect(output).toContain("entry custom body");
		expect(output).toContain("[skill]");
		expect(output).toContain("Do it");
		expect(output).not.toContain("hidden-extension-entry");
	});

	it("updates a streaming assistant message and its running tool in place", () => {
		const { view, container, rendered } = newView();
		let state = stateFromSnapshot(snapshot([]));
		state = applyServerRecord(state, { type: "state_snapshot", seq: 1, state: snapshot([]) });
		view.update(state);

		const streamingToolCall = { type: "toolCall", id: "t1", name: "bash", arguments: { command: "ls" } } as const;
		const records: ServerRecord[] = [
			{ type: "event", seq: 2, event: { type: "message_start", message: assistant([]) } },
			{
				type: "event",
				seq: 3,
				event: {
					type: "message_update",
					message: assistant([{ type: "text", text: "Hel" }, streamingToolCall]),
					assistantMessageEvent: {
						type: "text_delta",
						contentIndex: 0,
						delta: "Hel",
						partial: assistant([{ type: "text", text: "Hel" }]) as never,
					},
				},
			},
			{
				type: "event",
				seq: 4,
				event: {
					type: "message_end",
					message: assistant([{ type: "text", text: "Hello" }, streamingToolCall]),
				},
			},
			{
				type: "event",
				seq: 5,
				event: { type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "ls" } },
			},
			{
				type: "event",
				seq: 6,
				event: {
					type: "tool_execution_update",
					toolCallId: "t1",
					toolName: "bash",
					args: { command: "ls" },
					partialResult: { content: [{ type: "text", text: "partial-out" }] },
				},
			},
			{
				type: "event",
				seq: 7,
				event: {
					type: "tool_execution_end",
					toolCallId: "t1",
					toolName: "bash",
					result: { content: [{ type: "text", text: "final-out" }] },
					isError: false,
				},
			},
		];
		for (const record of records) {
			state = applyServerRecord(state, record);
			view.update(state);
		}

		const output = rendered();
		expect(output).toContain("Hello");
		expect(output).toContain("final-out");
		// One assistant component and one tool row; deltas and tool updates did not append copies.
		expect(container.children).toHaveLength(2);
	});

	it("rebuilds from scratch when a new snapshot replaces the session", () => {
		const { view, container, rendered } = newView();
		const first = stateFromSnapshot(
			snapshot([
				{
					id: "e1",
					parentId: null,
					timestamp: "2026-12-16T00:00:00.000Z",
					type: "message",
					message: user("first session"),
				},
			]),
		);
		view.update(first);
		expect(rendered()).toContain("first session");

		const second = applyServerRecord(first, {
			type: "state_snapshot",
			seq: 2,
			state: snapshot([
				{
					id: "e9",
					parentId: null,
					timestamp: "2026-12-16T00:00:01.000Z",
					type: "message",
					message: user("second session"),
				},
			]),
		});
		view.update(second);
		expect(container.children).toHaveLength(1);
		expect(rendered()).toContain("second session");
		expect(rendered()).not.toContain("first session");
	});

	it("adopts a live message when its persisted entry arrives instead of drawing it twice", () => {
		const { view, container, rendered } = newView();
		let state = stateFromSnapshot(snapshot([]));
		state = applyServerRecord(state, { type: "state_snapshot", seq: 1, state: snapshot([]) });
		state = applyServerRecord(state, {
			type: "event",
			seq: 2,
			event: { type: "message_start", message: user("typed prompt") },
		});
		view.update(state);
		expect(container.children).toHaveLength(1);
		state = applyServerRecord(state, {
			type: "event",
			seq: 3,
			event: {
				type: "entry_appended",
				entry: {
					id: "e1",
					parentId: null,
					timestamp: "2026-12-16T00:00:00.000Z",
					type: "message",
					message: user("typed prompt"),
				},
			},
		});
		view.update(state);
		expect(container.children).toHaveLength(1);
		expect(rendered().match(/typed prompt/g)).toHaveLength(1);
	});
});

describe("TranscriptView expansion", () => {
	it("clears the previous transcript when a new snapshot epoch arrives", () => {
		const { view, rendered } = newView();
		const oldEntries: SessionState["entries"] = [
			{
				id: "e1",
				parentId: null,
				timestamp: "2026-12-16T00:00:00.000Z",
				type: "message",
				message: user("old session prompt"),
			},
		];
		const oldState = snapshot(oldEntries);
		const initial = applyServerRecord(stateFromSnapshot(oldState), {
			type: "state_snapshot",
			seq: 1,
			state: oldState,
		});
		view.update(initial);
		expect(rendered()).toContain("old session prompt");

		const newEntries: SessionState["entries"] = [
			{
				id: "e2",
				parentId: null,
				timestamp: "2026-12-16T00:00:01.000Z",
				type: "message",
				message: user("fresh session prompt"),
			},
		];
		const newState = snapshot(newEntries);
		view.update(
			applyServerRecord(initial, {
				type: "state_snapshot",
				seq: 2,
				state: newState,
			}),
		);
		expect(rendered()).not.toContain("old session prompt");
		expect(rendered()).toContain("fresh session prompt");
	});

	it("toggles thinking blocks and tool output across the transcript", () => {
		const { view, rendered } = newView();
		const thinking: AssistantMessage["content"] = [
			{ type: "thinking", thinking: "secret thought" },
			{ type: "text", text: "answer" },
		] as unknown as AssistantMessage["content"];
		const entries: SessionState["entries"] = [
			{
				id: "e1",
				parentId: null,
				timestamp: "2026-12-16T00:00:00.000Z",
				type: "message",
				message: assistant(thinking),
			},
		];
		view.update(
			applyServerRecord(stateFromSnapshot(snapshot(entries)), {
				type: "state_snapshot",
				seq: 1,
				state: snapshot(entries),
			}),
		);
		expect(rendered()).toContain("secret thought");
		expect(view.toggleThinking()).toBe(true);
		expect(rendered()).not.toContain("secret thought");
		expect(rendered()).toContain("Thinking...");
		expect(view.toggleThinking()).toBe(false);
		expect(rendered()).toContain("secret thought");

		const toolEntries: SessionState["entries"] = [
			{
				id: "e2",
				parentId: null,
				timestamp: "2026-12-16T00:00:00.000Z",
				type: "message",
				message: assistant([{ type: "toolCall", id: "t1", name: "read", arguments: { path: "a.txt" } }]),
			},
		];
		view.update({ ...stateFromSnapshot(snapshot(toolEntries)), snapshotEpoch: 99 });
		expect(view.toggleToolsExpanded()).toBe(true);
		expect(view.toggleToolsExpanded()).toBe(false);
	});

	it("renders notice entries and merges back-to-back cache warming notices", () => {
		const stamp = "2026-12-16T00:00:00.000Z";
		const notice = (id: string, value: WireNotice): SessionState["entries"][number] => ({
			id,
			parentId: null,
			timestamp: stamp,
			type: "notice",
			notice: value,
		});
		const entries: SessionState["entries"] = [
			notice("n1", { kind: "cache_warm", cost: 0.0002, note: "idle" }),
			notice("n2", { kind: "cache_warm", cost: 0.0003, note: "idle" }),
			notice("n3", { kind: "cache_miss", text: "Cache miss: 30k tokens re-billed (~$0.05)" }),
			notice("n4", { kind: "reasoning_drop", text: "OpenAI dropped 1 reasoning item" }),
			notice("n5", { kind: "new_version", text: "pi 2.0 is available" }),
		];
		const { view, rendered } = newView();
		view.update(stateFromSnapshot(snapshot(entries)));
		const output = rendered();
		expect(output.match(/Cache warmed/g)?.length).toBe(1);
		expect(output).toContain("Cache warmed (idle): $0.0005");
		expect(output).toContain("Cache miss: 30k tokens re-billed (~$0.05)");
		expect(output).toContain("OpenAI dropped 1 reasoning item");
		expect(output).toContain("pi 2.0 is available");
	});
});

describe("BlobReader", () => {
	it("reads a blob reference from the announced directory and caches it", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-blobs-"));
		dirs.push(dir);
		const bytes = Buffer.from("image bytes");
		const hash = "a".repeat(64);
		writeFileSync(join(dir, hash), bytes);
		const reader = new BlobReader();
		reader.setDirectory(dir);

		const ref = `blob:sha256:${hash}`;
		expect(reader.read(ref)).toBe(bytes.toString("base64"));
		expect(reader.resolveContent([{ type: "image", data: ref, mimeType: "image/png" }])).toEqual([
			{ type: "image", data: bytes.toString("base64"), mimeType: "image/png" },
		]);
	});

	it("leaves malformed and missing references unchanged", () => {
		const reader = new BlobReader();
		reader.setDirectory(mkdtempSync(join(tmpdir(), "pi-blobs-")));
		const blocks = [
			{ type: "image", data: "not-a-ref", mimeType: "image/png" },
			{ type: "image", data: `blob:sha256:${"b".repeat(64)}`, mimeType: "image/png" },
		];
		expect(reader.resolveContent(blocks)).toBe(blocks);
	});
});
