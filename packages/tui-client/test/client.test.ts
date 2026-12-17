/**
 * The attach client against scripted servers: handshake, snapshot, commands, and the ways a connection ends.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AttachClient } from "../src/client.ts";

const FIXTURE = readFileSync(new URL("./fixtures/turn.jsonl", import.meta.url), "utf8");

interface Scripted {
	socketPath: string;
	received: string[];
	close: () => Promise<void>;
}

const open: Scripted[] = [];

afterEach(async () => {
	await Promise.all(open.splice(0).map((server) => server.close()));
});

/** A server that answers the hello with the given lines and records everything after it. */
async function scriptedServer(lines: string[], endAfterLines = false): Promise<Scripted> {
	const socketPath = join(tmpdir(), `pi-client-${process.pid}-${Math.random().toString(36).slice(2)}.sock`);
	const received: string[] = [];
	const sockets = new Set<Socket>();
	const server: Server = createServer((socket) => {
		sockets.add(socket);
		socket.setEncoding("utf8");
		let buffer = "";
		let greeted = false;
		socket.on("data", (chunk: string) => {
			buffer += chunk;
			let newline = buffer.indexOf("\n");
			while (newline !== -1) {
				const line = buffer.slice(0, newline);
				buffer = buffer.slice(newline + 1);
				if (line.length === 0) {
					continue;
				}
				received.push(line);
				if (!greeted) {
					greeted = true;
					socket.write(`${lines.join("\n")}\n`);
					if (endAfterLines) {
						socket.end();
					}
				}
				newline = buffer.indexOf("\n");
			}
		});
		socket.on("close", () => sockets.delete(socket));
	});
	await new Promise<void>((resolve) => server.listen(socketPath, resolve));
	const handle: Scripted = {
		socketPath,
		received,
		close: async () => {
			for (const socket of sockets) {
				socket.destroy();
			}
			await new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
	open.push(handle);
	return handle;
}

/** Waits for the client to reach a state; the stream arrives right after the snapshot promise resolves. */
async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) {
			throw new Error("the client did not reach the expected state");
		}
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

describe("AttachClient", () => {
	it("dials, shakes hands, and returns the state after the snapshot", async () => {
		const server = await scriptedServer(FIXTURE.split("\n").filter((line) => line.length > 0));
		const client = new AttachClient({ socketPath: server.socketPath, client: { name: "test", version: "0" } });
		const state = await client.connect();
		expect(state.session.session.id).toBe("s1");
		// The handshake resolves on the snapshot; the rest of the turn follows in the same stream.
		await waitFor(() => client.current?.lastSeq === 9);
		expect(client.current?.messages).toHaveLength(2);
		expect(client.current?.tools.get("t1")?.done).toBe(true);
		expect(JSON.parse(server.received[0]!)).toMatchObject({
			type: "hello",
			client: { name: "test", version: "0" },
			capabilities: ["auth", "extension-ui", "terminal"],
		});
		client.close();
	});

	it("refuses a server that speaks another protocol version", async () => {
		const welcome = JSON.parse(FIXTURE.split("\n")[0]!) as { protocolVersion: number };
		welcome.protocolVersion = 999;
		const server = await scriptedServer([JSON.stringify(welcome)]);
		const client = new AttachClient({ socketPath: server.socketPath, client: { name: "test", version: "0" } });
		await expect(client.connect()).rejects.toThrow(/protocol version 999/);
	});

	it("refuses a snapshot that arrives before the welcome", async () => {
		const lines = FIXTURE.split("\n").filter((line) => line.length > 0);
		const server = await scriptedServer([lines[1]!]);
		const client = new AttachClient({ socketPath: server.socketPath, client: { name: "test", version: "0" } });
		await expect(client.connect()).rejects.toThrow(/snapshot before its welcome/);
	});

	it("sends commands with the id the response will carry", async () => {
		const server = await scriptedServer(FIXTURE.split("\n").filter((line) => line.length > 0));
		const client = new AttachClient({ socketPath: server.socketPath, client: { name: "test", version: "0" } });
		await client.connect();
		client.send({ type: "prompt", message: "hello" }, "c42");
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(JSON.parse(server.received.at(-1)!)).toEqual({
			type: "command",
			id: "c42",
			command: { type: "prompt", message: "hello" },
		});
		client.close();
	});

	it("asks the server to detach when it closes", async () => {
		const server = await scriptedServer(FIXTURE.split("\n").filter((line) => line.length > 0));
		const client = new AttachClient({ socketPath: server.socketPath, client: { name: "test", version: "0" } });
		await client.connect();
		client.close();
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(JSON.parse(server.received.at(-1)!)).toEqual({ type: "bye", reason: "detach" });
	});

	it("reports a server bye as the reason the connection ended", async () => {
		const lines = FIXTURE.split("\n").filter((line) => line.length > 0);
		const bye = JSON.stringify({ type: "bye", seq: 10, reason: "busy", message: "another client is attached" });
		const server = await scriptedServer([...lines, bye], true);
		const client = new AttachClient({ socketPath: server.socketPath, client: { name: "test", version: "0" } });
		const ended = new Promise<string>((resolve) => {
			client.onClose((close) => resolve(close.bye?.reason ?? "no bye"));
		});
		await client.connect();
		expect(await ended).toBe("busy");
	});
});
