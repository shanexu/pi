/**
 * Client command dispatch against a fake server: the command layer's protocol calls travel through
 * AttachClient's request/response correlation and come back as typed data.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Command, CommandFor, CommandResultOf, CommandType } from "@earendil-works/pi-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { AttachClient } from "../src/client.ts";
import { type CommandHost, executeCommand, parseCommandInput } from "../src/commands/index.ts";

const HANDSHAKE = readFileSync(new URL("./fixtures/turn.jsonl", import.meta.url), "utf8")
	.split("\n")
	.filter((line) => line.length > 0)
	.slice(0, 2);

interface FakeServer {
	socketPath: string;
	commands: Command[];
	close: () => Promise<void>;
}

const open: FakeServer[] = [];

afterEach(async () => {
	await Promise.all(open.splice(0).map((server) => server.close()));
});

/** A server that completes the handshake and answers the commands these tests dispatch. */
async function fakeServer(): Promise<FakeServer> {
	const socketPath = join(tmpdir(), `pi-command-${process.pid}-${Math.random().toString(36).slice(2)}.sock`);
	const commands: Command[] = [];
	const sockets = new Set<Socket>();
	const answers: Record<string, unknown> = {
		get_session_stats: {
			totalMessages: 2,
			userMessages: 1,
			assistantMessages: 1,
			toolCalls: 0,
			toolResults: 0,
			sessionFile: "/work/s1.jsonl",
			sessionId: "s1",
			entryCount: 2,
			leafId: "e2",
			tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, total: 10 },
			cost: 0.5,
			cacheWarmingMode: "idle",
			cacheWarmingStatus: "Idle",
			cacheWaste: { missedTokens: 100, missCount: 1, missedCost: 0.02 },
			usageBreakdown: [
				{ key: "p/m", cost: 0.5, tokens: 10 },
				{ key: "Tools/summaries", cost: 0.1, tokens: 5 },
			],
		},
		get_state: {
			model: { provider: "p", id: "m", name: "M" },
			thinkingLevel: "high",
			isStreaming: false,
			isCompacting: false,
			steeringMode: "one-at-a-time",
			followUpMode: "one-at-a-time",
			sessionFile: "/work/s1.jsonl",
			sessionId: "s1",
			sessionName: "demo",
			autoCompactionEnabled: true,
			messageCount: 2,
			pendingMessageCount: 0,
		},
		get_available_thinking_levels: { levels: ["off", "high"] },
		set_session_name: undefined,
		set_thinking_level: undefined,
	};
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
				if (line.length > 0) {
					if (!greeted) {
						greeted = true;
						socket.write(`${HANDSHAKE.join("\n")}\n`);
					} else {
						const record = JSON.parse(line) as { type?: string; id?: string; command?: Command };
						if (record.type === "command" && record.command !== undefined && record.id !== undefined) {
							commands.push(record.command);
							seq += 1;
							socket.write(
								`${JSON.stringify({
									type: "response",
									seq,
									id: record.id,
									command: record.command.type,
									success: true,
									...(record.command.type in answers ? { data: answers[record.command.type] } : {}),
								})}\n`,
							);
						}
					}
				}
				newline = buffer.indexOf("\n");
			}
		});
		socket.on("close", () => sockets.delete(socket));
	});
	await new Promise<void>((resolve) => server.listen(socketPath, resolve));
	const handle: FakeServer = {
		socketPath,
		commands,
		close: async () => {
			for (const socket of sockets) socket.destroy();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
	open.push(handle);
	return handle;
}

/** The host seam, backed by the connected client instead of a fixture record map. */
function clientHost(client: AttachClient, sessionCommands: string[] = []): CommandHost & { sent: Command[] } {
	const sent: Command[] = [];
	return {
		sent,
		call: async <K extends CommandType>(command: CommandFor<K>): Promise<CommandResultOf<K>> => {
			const response = await client.request(command);
			if (!response.success) {
				throw new Error(response.error ?? `${command.type} failed`);
			}
			return response.data as CommandResultOf<K>;
		},
		send: (command) => {
			sent.push(command);
			void client.request(command);
		},
		sessionCommands: () => new Set(sessionCommands),
		copyText: async () => true,
		confirm: async () => true,
		selectModel: async () => undefined,
		selectThinkingLevel: async () => undefined,
		selectScopedModels: async () => undefined,
		selectTheme: async () => undefined,
		selectSettings: async () => undefined,
		selectTrust: async () => undefined,
		selectSession: async () => undefined,
		selectFork: async () => undefined,
		selectTree: async () => undefined,
		login: async () => {},
		logout: async () => {},
		bugReport: async () => {},
		detach: () => client.close(),
	};
}

/** Polls until the fake server has seen the command the client sent fire-and-forget. */
async function waitForCommand(server: FakeServer, type: string): Promise<Command | undefined> {
	const deadline = Date.now() + 2000;
	while (Date.now() < deadline) {
		const found = server.commands.find((command) => command.type === type);
		if (found !== undefined) return found;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	return undefined;
}

describe("command dispatch with a fake server", () => {
	it("reads /status and /session through request responses", async () => {
		const server = await fakeServer();
		const client = new AttachClient({ socketPath: server.socketPath, client: { name: "test", version: "0" } });
		await client.connect();
		const host = clientHost(client);

		const status = await executeCommand(parseCommandInput("/status"), host);
		expect(status.kind === "handled" ? status.text : "").toBe(
			"Messages: 2\nTokens: in 1, out 2, cache read 3, cache write 4\nCost: $0.5000",
		);

		const session = await executeCommand(parseCommandInput("/session"), host);
		expect(session.kind === "handled" ? session.text : "").toBe(
			[
				"Session: demo (s1)",
				"Model: p/m",
				"Thinking: high",
				"File: /work/s1.jsonl",
				"Entries: 2 (leaf e2)",
				"Messages: 2 total (1 user, 1 assistant)",
				"Tools: 0 calls, 0 results",
				"Tokens: 8 in (3 cached, 5 uncached), 2 out, 10 total",
				"Cache warming: idle; Idle",
				"Cost: $0.500; 100 tokens re-billed ($0.020, 1 miss)",
				"  p/m: $0.500 (10 tokens)",
				"  Tools/summaries: $0.100 (5 tokens)",
			].join("\n"),
		);
		expect(server.commands.map((command) => command.type)).toEqual([
			"get_session_stats",
			"get_state",
			"get_session_stats",
		]);
		client.close();
	});

	it("sends a typed command from /name and fire-and-forget input from /thinking", async () => {
		const server = await fakeServer();
		const client = new AttachClient({ socketPath: server.socketPath, client: { name: "test", version: "0" } });
		await client.connect();
		const host = clientHost(client);

		const named = await executeCommand(parseCommandInput("/name demo"), host);
		expect(named.kind === "handled" ? named.text : "").toBe("Session name: demo");
		expect(server.commands[0]).toEqual({ type: "set_session_name", name: "demo" });

		const thinking = await executeCommand(parseCommandInput("/thinking high"), host);
		expect(thinking.kind === "handled" ? thinking.text : "").toBe("Thinking: high");
		expect(await waitForCommand(server, "set_thinking_level")).toEqual({
			type: "set_thinking_level",
			level: "high",
		});
		expect(host.sent).toEqual([{ type: "set_thinking_level", level: "high" }]);
		client.close();
	});
});
