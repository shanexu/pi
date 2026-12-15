/**
 * The unix socket transport: a client attaches over a real socket, a second client is refused, a
 * stale socket file from a killed server is replaced, and large records survive the write queue.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerRecord } from "@earendil-works/pi-protocol";
import { PROTOCOL_VERSION } from "@earendil-works/pi-protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentSessionRuntime } from "../../src/core/agent-session-runtime.ts";
import { BlobStore } from "../../src/core/blob-store.ts";
import { SessionServer } from "../../src/modes/serve/session-server.ts";
import { type SocketServer, startSocketServer } from "../../src/modes/serve/socket-transport.ts";

const tempDirs: string[] = [];
const servers: SocketServer[] = [];

afterEach(async () => {
	for (const server of servers.splice(0)) await server.close();
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempSocketPath(): { dir: string; socketPath: string } {
	const dir = mkdtempSync(join(tmpdir(), "pi-socket-"));
	tempDirs.push(dir);
	return { dir, socketPath: join(dir, "session-1.sock") };
}

/**
 * A runtime whose one session holds one entry. `entryText` is what the snapshot carries, so a large
 * value proves the socket write queue delivers whole records.
 */
function fakeRuntime(entryText: string): AgentSessionRuntime {
	const session = {
		sessionId: "session-1",
		sessionFile: "/tmp/session-1.jsonl",
		sessionName: undefined,
		model: { provider: "test", id: "test-model" },
		thinkingLevel: "off",
		isStreaming: false,
		isCompacting: false,
		steeringMode: "all",
		followUpMode: "all",
		autoCompactionEnabled: true,
		messageCount: 0,
		pendingMessageCount: 0,
		messages: [],
		getSteeringMessages: () => [],
		getFollowUpMessages: () => [],
		getLastAssistantText: () => entryText,
		subscribe: () => () => {},
		bindExtensions: async () => {},
		sessionManager: {
			getEntries: () => [
				{
					id: "e1",
					parentId: null,
					timestamp: "2026-01-01T00:00:00.000Z",
					type: "message",
					message: { role: "assistant", content: [{ type: "text", text: entryText }] },
				},
			],
			getCwd: () => "/tmp",
		},
	};
	return {
		session,
		setRebindSession: () => {},
		newSession: async () => ({ cancelled: false }),
		fork: async () => ({ cancelled: false }),
		switchSession: async () => ({ cancelled: false }),
	} as unknown as AgentSessionRuntime;
}

/** Starts a server on a fresh socket and remembers it for cleanup. */
async function startServer(socketPath: string, entryText = "hello"): Promise<{ socketPath: string; blobsDir: string }> {
	const blobsDir = join(socketPath, "..", "blobs");
	const server = new SessionServer({
		runtimeHost: fakeRuntime(entryText),
		server: { name: "pi", version: "test" },
		blobs: new BlobStore(blobsDir),
	});
	const socketServer = await startSocketServer({
		socketPath,
		onConnection: (connection) => {
			const accepted = server.attach(connection);
			connection.onClose(() => server.detach(connection));
			return (line) => {
				if (accepted) server.receive(line);
			};
		},
	});
	servers.push(socketServer);
	return { socketPath, blobsDir };
}

function helloLine(): string {
	return `${JSON.stringify({
		type: "hello",
		protocolVersion: PROTOCOL_VERSION,
		client: { name: "test", version: "0.0.0" },
		capabilities: [],
	})}\n`;
}

/** Collects parsed records off one socket until `count` arrived or the timeout passes. */
function readRecords(socket: Socket, count: number): Promise<ServerRecord[]> {
	const records: ServerRecord[] = [];
	return new Promise((resolve, reject) => {
		let buffer = "";
		const timer = setTimeout(() => {
			socket.off("data", onData);
			reject(new Error(`timed out after ${records.length} of ${count} records`));
		}, 5000);
		const onData = (chunk: Buffer) => {
			buffer += chunk.toString();
			for (let index = buffer.indexOf("\n"); index !== -1; index = buffer.indexOf("\n")) {
				records.push(JSON.parse(buffer.slice(0, index)) as ServerRecord);
				buffer = buffer.slice(index + 1);
			}
			if (records.length >= count) {
				clearTimeout(timer);
				socket.off("data", onData);
				resolve(records);
			}
		};
		socket.on("data", onData);
	});
}

describe("unix socket transport", () => {
	it("serves the handshake over a unix socket", async () => {
		const { socketPath } = tempSocketPath();
		await startServer(socketPath);
		const client = connect(socketPath);
		client.write(helloLine());
		const records = await readRecords(client, 2);
		client.destroy();
		expect(records.map((record) => record.type)).toEqual(["welcome", "state_snapshot"]);
		expect(records.map((record) => record.seq)).toEqual([1, 2]);
	});

	it("answers a command over the socket", async () => {
		const { socketPath } = tempSocketPath();
		await startServer(socketPath);
		const client = connect(socketPath);
		client.write(helloLine());
		await readRecords(client, 2);
		const response = readRecords(client, 1);
		client.write(`${JSON.stringify({ type: "command", id: "1", command: { type: "get_state" } })}\n`);
		const [record] = await response;
		client.destroy();
		expect(record.type).toBe("response");
		expect(record.type === "response" && record.success).toBe(true);
	});

	it("refuses a second client with bye busy", async () => {
		const { socketPath } = tempSocketPath();
		await startServer(socketPath);
		const first = connect(socketPath);
		first.write(helloLine());
		await readRecords(first, 2);
		const second = connect(socketPath);
		const [record] = await readRecords(second, 1);
		first.destroy();
		second.destroy();
		expect(record.type).toBe("bye");
		expect(record.type === "bye" && record.reason).toBe("busy");
	});

	it("replaces a stale socket file left by a killed server", async () => {
		const { socketPath } = tempSocketPath();
		writeFileSync(socketPath, "stale");
		await startServer(socketPath);
		const client = connect(socketPath);
		client.write(helloLine());
		const records = await readRecords(client, 2);
		client.destroy();
		expect(records[0]?.type).toBe("welcome");
	});

	it("delivers a snapshot with a 2 MB entry without dropping records", async () => {
		const { socketPath } = tempSocketPath();
		const big = "x".repeat(2 * 1024 * 1024);
		await startServer(socketPath, big);
		const client = connect(socketPath);
		client.write(helloLine());
		const records = await readRecords(client, 2);
		client.destroy();
		const snapshot = records[1];
		expect(snapshot?.type).toBe("state_snapshot");
		const entry = snapshot?.type === "state_snapshot" ? snapshot.state.entries[0] : undefined;
		expect(JSON.stringify(entry)).toContain(`"text":"${big}`);
	});
});
