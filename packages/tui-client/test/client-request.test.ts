/**
 * `AttachClient.request`: command ids, the response that answers them, and the two ways the answer is lost.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AttachClient } from "../src/client.ts";

const HANDSHAKE = readFileSync(new URL("./fixtures/turn.jsonl", import.meta.url), "utf8")
	.split("\n")
	.filter((line) => line.length > 0)
	.slice(0, 2);

interface Scripted {
	socketPath: string;
	close: () => Promise<void>;
}

const open: Scripted[] = [];

afterEach(async () => {
	await Promise.all(open.splice(0).map((server) => server.close()));
});

/** A server that completes the handshake and then answers each command through `answer`. */
async function answeringServer(answer: (line: string) => string | undefined): Promise<Scripted> {
	const socketPath = join(tmpdir(), `pi-request-${process.pid}-${Math.random().toString(36).slice(2)}.sock`);
	const sockets = new Set<Socket>();
	const server: Server = createServer((socket) => {
		sockets.add(socket);
		socket.setEncoding("utf8");
		let buffer = "";
		let greeted = false;
		let seq = 2;
		socket.on("data", (chunk: string) => {
			buffer += chunk;
			let newline = buffer.indexOf("\n");
			while (newline !== -1) {
				const line = buffer.slice(0, newline);
				buffer = buffer.slice(newline + 1);
				if (line.length === 0) {
					continue;
				}
				if (!greeted) {
					greeted = true;
					socket.write(`${HANDSHAKE.join("\n")}\n`);
				} else {
					const reply = answer(line);
					if (reply !== undefined) {
						seq += 1;
						socket.write(`${reply.replace('"seq":0', `"seq":${seq}`)}\n`);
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

/** The response the server should send for the command line, echoing its id. */
function respondWith(line: string, success: boolean, data?: unknown): string {
	const record = JSON.parse(line) as { id: string; command: { type: string } };
	return JSON.stringify({
		type: "response",
		seq: 0,
		id: record.id,
		command: record.command.type,
		success,
		...(data === undefined ? {} : { data }),
		...(success ? {} : { error: "the session said no" }),
	});
}

describe("AttachClient.request", () => {
	it("resolves with the response carrying the command's id", async () => {
		const server = await answeringServer((line) => respondWith(line, true, { ok: true }));
		const client = new AttachClient({ socketPath: server.socketPath, client: { name: "test", version: "0" } });
		await client.connect();
		const response = await client.request({ type: "get_state" });
		expect(response.success).toBe(true);
		expect(response.data).toEqual({ ok: true });
		client.close();
	});

	it("resolves a failed command instead of rejecting it", async () => {
		const server = await answeringServer((line) => respondWith(line, false));
		const client = new AttachClient({ socketPath: server.socketPath, client: { name: "test", version: "0" } });
		await client.connect();
		const response = await client.request({ type: "set_session_name", name: "x" });
		expect(response.success).toBe(false);
		expect(response.error).toBe("the session said no");
		client.close();
	});

	it("rejects when the server does not answer in time", async () => {
		const server = await answeringServer(() => undefined);
		const client = new AttachClient({ socketPath: server.socketPath, client: { name: "test", version: "0" } });
		await client.connect();
		await expect(client.request({ type: "get_state" }, { timeoutMs: 50 })).rejects.toThrow(
			/no response to get_state after 50ms/,
		);
		client.close();
	});

	it("rejects pending requests when the connection ends", async () => {
		const server = await answeringServer(() => undefined);
		const client = new AttachClient({ socketPath: server.socketPath, client: { name: "test", version: "0" } });
		await client.connect();
		const pending = client.request({ type: "get_state" });
		client.close();
		await expect(pending).rejects.toThrow(/closed the connection/);
	});
});
