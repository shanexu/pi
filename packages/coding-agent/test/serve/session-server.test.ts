/**
 * The attach handshake: the order of the first two records, their numbering, and the two ways a
 * server refuses a client.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerRecord, SnapshotRecord } from "@earendil-works/pi-protocol";
import { PROTOCOL_VERSION } from "@earendil-works/pi-protocol";
import { describe, expect, it } from "vitest";
import type { AgentSessionEvent } from "../../src/core/agent-session.ts";
import type { AgentSessionRuntime } from "../../src/core/agent-session-runtime.ts";
import { BlobStore } from "../../src/core/blob-store.ts";
import { SessionServer } from "../../src/modes/serve/session-server.ts";
import type { SessionTransport } from "../../src/modes/serve/transport.ts";

/** Records every line the server writes; the test reads them back after the handshake. */
class RecordingTransport implements SessionTransport {
	readonly lines: string[] = [];
	closed: string | undefined;

	async send(line: string): Promise<void> {
		this.lines.push(line);
	}

	close(reason: string): void {
		this.closed = reason;
	}

	records(): ServerRecord[] {
		return this.lines.map((line) => JSON.parse(line) as ServerRecord);
	}
}

/**
 * The session members the handshake, the snapshot and `get_state` read; the rest of `AgentSession`
 * never runs here.
 */
function fakeSession(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		sessionId: "session-1",
		sessionFile: "/tmp/session-1.jsonl",
		sessionName: undefined,
		model: { provider: "test", id: "test-model" },
		thinkingLevel: "off",
		isStreaming: false,
		getSteeringMessages: () => [],
		getFollowUpMessages: () => [],
		getLastAssistantText: () => "the last answer",
		subscribe: () => () => {},
		bindExtensions: async () => {},
		sessionManager: { getEntries: () => [], getCwd: () => "/tmp" },
		...overrides,
	};
}

function runtimeOf(session: Record<string, unknown>): AgentSessionRuntime {
	return {
		session,
		setRebindSession: () => {},
		newSession: async () => ({ cancelled: false }),
		fork: async () => ({ cancelled: false }),
		switchSession: async () => ({ cancelled: false }),
	} as unknown as AgentSessionRuntime;
}

/** A runtime whose session subscription the test can push events into. */
function runtimeWithEvents(overrides: Record<string, unknown> = {}): {
	runtime: AgentSessionRuntime;
	emit: (event: AgentSessionEvent) => void;
} {
	const subscribers = new Set<(event: AgentSessionEvent) => void>();
	const session = fakeSession({
		subscribe: (handler: (event: AgentSessionEvent) => void) => {
			subscribers.add(handler);
			return () => subscribers.delete(handler);
		},
		...overrides,
	});
	return {
		runtime: runtimeOf(session),
		emit: (event) => {
			for (const subscriber of subscribers) subscriber(event);
		},
	};
}

function fakeRuntime(): AgentSessionRuntime {
	return runtimeOf(fakeSession());
}

function createServer(blobsDir: string, runtimeHost: AgentSessionRuntime = fakeRuntime()): SessionServer {
	return new SessionServer({
		runtimeHost,
		server: { name: "pi", version: "test" },
		blobs: new BlobStore(blobsDir),
	});
}

/** The command path is asynchronous, so the response is read back when it lands. */
async function waitForResponse(transport: RecordingTransport): Promise<ServerRecord | undefined> {
	for (let attempt = 0; attempt < 100; attempt++) {
		const response = transport.records().find((record) => record.type === "response");
		if (response) return response;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	return undefined;
}

const hello = JSON.stringify({
	type: "hello",
	protocolVersion: PROTOCOL_VERSION,
	client: { name: "test-client", version: "1" },
	capabilities: [],
});

describe("SessionServer handshake", () => {
	it("answers a hello with a welcome, then the snapshot, numbered from one", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-server-"));
		try {
			const server = createServer(dir);
			const transport = new RecordingTransport();
			server.attach(transport);
			server.receive(hello);
			await server.dispose();

			const records = transport.records();
			expect(records[0]).toMatchObject({ type: "welcome", seq: 1, protocolVersion: PROTOCOL_VERSION });
			expect(records[1]).toMatchObject({ type: "state_snapshot", seq: 2 });
			expect(records.map((record) => record.type)).toEqual(["welcome", "state_snapshot", "bye"]);

			let previous = 0;
			for (const record of records) {
				expect(record.seq).toBe(previous + 1);
				previous = record.seq;
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("sends nothing before the hello and nothing twice", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-server-"));
		try {
			const server = createServer(dir);
			const transport = new RecordingTransport();
			server.attach(transport);
			expect(transport.lines).toEqual([]);

			server.receive(hello);
			server.receive(hello);
			await server.dispose();

			expect(transport.records().filter((record) => record.type === "welcome")).toHaveLength(1);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("refuses a client that speaks another protocol version", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-server-"));
		try {
			const server = createServer(dir);
			const transport = new RecordingTransport();
			server.attach(transport);
			server.receive(JSON.stringify({ ...JSON.parse(hello), protocolVersion: 99 }));
			await server.dispose();

			const records = transport.records();
			expect(records).toHaveLength(1);
			expect(records[0]).toMatchObject({ type: "bye", seq: 1, reason: "protocol-mismatch" });
			const bye = records[0];
			expect(bye.type === "bye" ? bye.message : undefined).toContain(String(PROTOCOL_VERSION));
			expect(transport.closed).toBe("protocol-mismatch");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("answers a command with a numbered response", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-server-"));
		try {
			const server = createServer(dir);
			const transport = new RecordingTransport();
			server.attach(transport);
			server.receive(hello);
			server.receive(
				JSON.stringify({ type: "command", id: "command-1", command: { type: "get_last_assistant_text" } }),
			);
			const response = await waitForResponse(transport);
			await server.dispose();

			expect(response).toMatchObject({
				type: "response",
				seq: 3,
				id: "command-1",
				command: "get_last_assistant_text",
				success: true,
				data: { text: "the last answer" },
			});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("tells a second client the server is busy", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-server-"));
		try {
			const server = createServer(dir);
			const first = new RecordingTransport();
			const second = new RecordingTransport();
			server.attach(first);
			server.attach(second);

			await server.dispose();

			// Sequence numbers are process-wide, so the rejected client's bye still takes one.
			expect(second.records()[0]).toMatchObject({ type: "bye", seq: 1, reason: "busy" });
			expect(second.closed).toBe("busy");
			expect(first.records().some((record) => record.type === "welcome")).toBe(false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

/** A transport whose sends are held until the test opens the gate, to observe close ordering. */
class HeldTransport implements SessionTransport {
	readonly lines: string[] = [];
	closed: string | undefined;
	private holding = true;
	private readonly gate: (() => void)[] = [];

	async send(line: string): Promise<void> {
		if (this.holding) await new Promise<void>((release) => this.gate.push(release));
		this.lines.push(line);
	}

	close(reason: string): void {
		this.closed = reason;
	}

	unhold(): void {
		this.holding = false;
		for (const release of this.gate.splice(0)) release();
	}
}

const partialMessage = (text: string) => ({
	role: "assistant",
	content: [{ type: "text", text }],
	api: "test",
	provider: "test",
	model: "test-model",
	usage: {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	},
	stopReason: "stop",
	timestamp: 1,
});

describe("SessionServer reconnect", () => {
	it("answers a reattach with a fresh snapshot, replays nothing, and keeps the in-flight turn", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-server-"));
		try {
			const { runtime, emit } = runtimeWithEvents();
			const server = createServer(dir, runtime);
			const first = new RecordingTransport();
			server.attach(first);
			server.receive(hello);
			emit({ type: "message_start", message: partialMessage("before detach") } as unknown as AgentSessionEvent);
			const lastSeqBeforeDetach = first.records().at(-1)?.seq ?? 0;

			server.detach(first);
			// The event arrives while no client is attached: it must reach the next snapshot, not a queue.
			emit({ type: "message_update", message: partialMessage("while away") } as unknown as AgentSessionEvent);

			const second = new RecordingTransport();
			server.attach(second);
			server.receive(hello);
			await server.dispose();

			const records = second.records();
			expect(records.map((record) => record.type)).toEqual(["welcome", "state_snapshot", "bye"]);
			expect(records[0].seq).toBeGreaterThan(lastSeqBeforeDetach);
			const snapshot = records[1] as SnapshotRecord;
			expect(JSON.stringify(snapshot.state.inFlight?.message)).toContain("while away");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("keeps the server attachable after a client's detach bye", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-server-"));
		try {
			const server = createServer(dir);
			const first = new RecordingTransport();
			server.attach(first);
			server.receive(hello);
			server.receive(JSON.stringify({ type: "bye", reason: "detach" }));
			expect(first.closed).toBe("detach");

			const second = new RecordingTransport();
			expect(server.attach(second)).toBe(true);
			server.receive(hello);
			await server.dispose();

			expect(second.records()[0]).toMatchObject({ type: "welcome" });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("refuses a command that arrives before the hello", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-server-"));
		try {
			const server = createServer(dir);
			const transport = new RecordingTransport();
			server.attach(transport);
			server.receive(JSON.stringify({ type: "command", id: "1", command: { type: "get_state" } }));
			await server.dispose();

			const records = transport.records();
			expect(records).toHaveLength(1);
			expect(records[0]).toMatchObject({ type: "bye", reason: "error" });
			expect(transport.closed).toBe("error");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("answers a command whose handling throws", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-server-"));
		try {
			const { runtime } = runtimeWithEvents({
				getLastAssistantText: () => {
					throw new Error("boom");
				},
			});
			const server = createServer(dir, runtime);
			const transport = new RecordingTransport();
			server.attach(transport);
			server.receive(hello);
			server.receive(
				JSON.stringify({ type: "command", id: "command-1", command: { type: "get_last_assistant_text" } }),
			);
			const response = await waitForResponse(transport);
			await server.dispose();

			expect(response).toMatchObject({ type: "response", success: false, error: "boom" });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("drops events that arrive before the handshake, since the snapshot carries them", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-server-"));
		try {
			const { runtime, emit } = runtimeWithEvents();
			const server = createServer(dir, runtime);
			const first = new RecordingTransport();
			server.attach(first);
			server.receive(hello);
			server.detach(first);

			// The client reattaches, but the session keeps running until its hello: an event in that
			// window is already part of the snapshot and must not be sent a second time.
			const second = new RecordingTransport();
			server.attach(second);
			emit({ type: "message_start", message: partialMessage("before hello") } as unknown as AgentSessionEvent);
			server.receive(hello);
			await server.dispose();

			const records = second.records();
			expect(records.map((record) => record.type)).toEqual(["welcome", "state_snapshot", "bye"]);
			const snapshot = records[1] as SnapshotRecord;
			expect(JSON.stringify(snapshot.state.inFlight?.message)).toContain("before hello");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("ends the server when the client asks for a shutdown", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-server-"));
		try {
			const { runtime, emit } = runtimeWithEvents();
			let stopped = 0;
			const server = new SessionServer({
				runtimeHost: runtime,
				server: { name: "pi", version: "test" },
				blobs: new BlobStore(dir),
				onClientShutdown: () => {
					stopped++;
				},
			});
			const transport = new RecordingTransport();
			server.attach(transport);
			server.receive(hello);
			server.receive(JSON.stringify({ type: "bye", reason: "shutdown" }));
			await new Promise((resolve) => setImmediate(resolve));

			expect(transport.records().at(-1)).toMatchObject({ type: "bye", reason: "shutdown" });
			expect(transport.closed).toBe("shutdown");
			expect(stopped).toBe(1);

			// Nothing follows the bye, and a closed server takes no new client.
			emit({ type: "message_start", message: partialMessage("after bye") } as unknown as AgentSessionEvent);
			const recordCount = transport.records().length;
			await server.dispose();
			expect(transport.records()).toHaveLength(recordCount);
			expect(server.attach(new RecordingTransport())).toBe(false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("writes the bye only after the records queued before it", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-server-"));
		try {
			const server = createServer(dir);
			const transport = new HeldTransport();
			server.attach(transport);
			server.receive(hello);
			const disposing = server.dispose();
			await new Promise((resolve) => setImmediate(resolve));

			expect(transport.closed).toBeUndefined();
			transport.unhold();
			await disposing;

			expect(transport.lines).toHaveLength(3);
			expect(transport.closed).toBe("shutdown");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
