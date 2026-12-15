import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BlobStore } from "../../src/core/blob-store.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { InFlightTracker, textFromToolResult } from "../../src/modes/serve/inflight.ts";
import { buildSessionState } from "../../src/modes/serve/snapshot.ts";

const dirs: string[] = [];

function newStore(): BlobStore {
	const dir = mkdtempSync(join(tmpdir(), "pi-snapshot-"));
	dirs.push(dir);
	return new BlobStore(dir);
}

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("InFlightTracker", () => {
	it("keeps the partial assistant message and running tool output", () => {
		const tracker = new InFlightTracker();
		tracker.observe({ type: "message_start", message: { role: "assistant", content: [] } } as never);
		tracker.observe({
			type: "message_update",
			message: { role: "assistant", content: [{ type: "text", text: "hi" }] },
		} as never);
		tracker.observe({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: {} } as never);
		tracker.observe({
			type: "tool_execution_update",
			toolCallId: "t1",
			toolName: "bash",
			args: {},
			partialResult: { content: [{ type: "text", text: "line 1" }] },
		} as never);

		expect(tracker.toState()).toMatchObject({
			contentIndex: 0,
			tools: [{ toolCallId: "t1", toolName: "bash", text: "line 1" }],
		});
	});

	it("drops a tool once it ends", () => {
		const tracker = new InFlightTracker();
		tracker.observe({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: {} } as never);
		tracker.observe({
			type: "tool_execution_end",
			toolCallId: "t1",
			toolName: "bash",
			result: { content: [] },
			isError: false,
		} as never);

		expect(tracker.toState()).toBeUndefined();
	});

	it("clears everything when the turn settles", () => {
		const tracker = new InFlightTracker();
		tracker.observe({ type: "message_start", message: { role: "assistant", content: [] } } as never);
		tracker.observe({ type: "agent_settled", aborted: false });

		expect(tracker.toState()).toBeUndefined();
	});
});

describe("textFromToolResult", () => {
	it("joins text blocks and skips images", () => {
		expect(
			textFromToolResult({
				content: [
					{ type: "text", text: "a" },
					{ type: "image", data: "x", mimeType: "image/png" },
					{ type: "text", text: "b" },
				],
			}),
		).toBe("ab");
	});

	it("returns an empty string for a result without content", () => {
		expect(textFromToolResult(undefined)).toBe("");
	});
});

describe("buildSessionState", () => {
	it("drops entries a client does not render and externalizes images", () => {
		const session = SessionManager.inMemory();
		const data = Buffer.alloc(4096, 5).toString("base64");
		const messageId = session.appendMessage({
			role: "user",
			content: [{ type: "image", data, mimeType: "image/png" }],
			timestamp: 1,
		});
		session.appendLabelChange(messageId, "checkpoint");

		const state = buildSessionState(
			{
				sessionId: "s1",
				sessionFile: undefined,
				sessionName: undefined,
				model: { provider: "anthropic", id: "claude-sonnet-4-6" },
				thinkingLevel: "high",
				isStreaming: false,
				getSteeringMessages: () => ["steer"],
				getFollowUpMessages: () => [],
				sessionManager: session,
			},
			new InFlightTracker(),
			newStore(),
		);

		expect(state.entries).toHaveLength(1);
		expect(state.entries[0].type).toBe("message");
		expect(JSON.stringify(state.entries)).toContain("blob:sha256:");
		expect(JSON.stringify(state.entries)).not.toContain(data);
		expect(state.model).toEqual({ provider: "anthropic", id: "claude-sonnet-4-6" });
		expect(state.thinkingLevel).toBe("high");
		expect(state.queue).toEqual({ steering: ["steer"], followUp: [] });
		expect(state.inFlight).toBeUndefined();
	});
});
