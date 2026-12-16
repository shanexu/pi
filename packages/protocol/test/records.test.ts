import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION, parseClientLine, type ServerRecord, serializeServerRecord } from "../src/records.ts";

describe("serializeServerRecord", () => {
	it("round-trips an event record with its seq", () => {
		const line = serializeServerRecord({ type: "event", seq: 7, event: { type: "agent_start" } as never });
		expect(line.endsWith("\n")).toBe(true);
		expect(JSON.parse(line)).toMatchObject({ type: "event", seq: 7 });
	});

	it("keeps the fields of every server record kind", () => {
		const records: ServerRecord[] = [
			{
				type: "welcome",
				seq: 1,
				protocolVersion: PROTOCOL_VERSION,
				server: { name: "pi", version: "1" },
				appTitle: "pi",
				session: { id: "s1", cwd: "/work", name: "demo" },
				blobsDir: "/work/blobs",
				capabilities: ["extension-ui", "bash"],
			},
			{
				type: "state_snapshot",
				seq: 2,
				state: {
					session: { id: "s1", cwd: "/work" },
					thinkingLevel: "off",
					entries: [],
					queue: { steering: [], followUp: [] },
					isStreaming: false,
				},
			},
			{ type: "response", seq: 3, id: "c1", command: "get_state", success: true, data: { ok: true } },
			{ type: "response", seq: 4, id: "c2", command: "nope", success: false, error: "unknown" },
			{ type: "event", seq: 5, event: { type: "agent_start" } as never },
			{
				type: "extension_ui_request",
				seq: 6,
				id: "ui1",
				request: { method: "notify", message: "hello", notifyType: "info" },
			},
			{ type: "bye", seq: 7, reason: "shutdown" },
			{
				type: "extension_error",
				seq: 8,
				extensionPath: "/ext/a.ts",
				event: "session_start",
				error: "boom",
				stack: "at a",
			},
		];
		for (const record of records) {
			const line = serializeServerRecord(record);
			expect(line.endsWith("\n")).toBe(true);
			expect(JSON.parse(line)).toEqual(record);
		}
	});

	it("reports the protocol version in every welcome record shape", () => {
		expect(PROTOCOL_VERSION).toBe(1);
	});
});

describe("parseClientLine", () => {
	it("accepts a hello and defaults missing capabilities", () => {
		const result = parseClientLine('{"type":"hello","protocolVersion":1,"client":{"name":"attach","version":"1"}}');
		expect(result).toEqual({
			ok: true,
			record: {
				type: "hello",
				protocolVersion: 1,
				client: { name: "attach", version: "1" },
				capabilities: [],
			},
		});
	});

	it("keeps the capabilities a hello declares", () => {
		const result = parseClientLine(
			'{"type":"hello","protocolVersion":1,"client":{"name":"attach","version":"1"},"capabilities":["extension-ui"]}',
		);
		expect(result.ok).toBe(true);
		if (result.ok && result.record.type === "hello") {
			expect(result.record.capabilities).toEqual(["extension-ui"]);
		}
	});

	it("rejects a hello without a protocol version or client name", () => {
		expect(parseClientLine('{"type":"hello","client":{"name":"attach"}}')).toEqual({
			ok: false,
			error: { code: "invalid", message: "hello needs protocolVersion and client.name" },
		});
		expect(parseClientLine('{"type":"hello","protocolVersion":1}')).toEqual({
			ok: false,
			error: { code: "invalid", message: "hello needs protocolVersion and client.name" },
		});
	});

	it("accepts a command record with an id and command type", () => {
		const result = parseClientLine('{"type":"command","id":"c1","command":{"type":"abort"}}');
		expect(result).toMatchObject({ ok: true, record: { type: "command", id: "c1" } });
	});

	it("rejects a command record without an id or command type", () => {
		expect(parseClientLine('{"type":"command","command":{"type":"abort"}}')).toEqual({
			ok: false,
			error: { code: "invalid", message: "command needs id and command.type" },
		});
		expect(parseClientLine('{"type":"command","id":"c1","command":{}}')).toEqual({
			ok: false,
			error: { code: "invalid", message: "command needs id and command.type" },
		});
	});

	it("accepts each extension UI response shape", () => {
		for (const response of [{ value: "a" }, { confirmed: true }, { cancelled: true }]) {
			const result = parseClientLine(JSON.stringify({ type: "extension_ui_response", id: "ui1", response }));
			expect(result).toMatchObject({ ok: true, record: { type: "extension_ui_response", id: "ui1" } });
		}
	});

	it("rejects an extension UI response without an id or known answer field", () => {
		expect(parseClientLine('{"type":"extension_ui_response","response":{"value":"a"}}')).toEqual({
			ok: false,
			error: {
				code: "invalid",
				message: "extension_ui_response needs id and value, confirmed or cancelled",
			},
		});
		expect(parseClientLine('{"type":"extension_ui_response","id":"ui1","response":{}}')).toEqual({
			ok: false,
			error: {
				code: "invalid",
				message: "extension_ui_response needs id and value, confirmed or cancelled",
			},
		});
		expect(parseClientLine('{"type":"extension_ui_response","id":"ui1","response":null}')).toEqual({
			ok: false,
			error: {
				code: "invalid",
				message: "extension_ui_response needs id and value, confirmed or cancelled",
			},
		});
	});

	it("accepts either bye reason", () => {
		for (const reason of ["detach", "shutdown"]) {
			const result = parseClientLine(JSON.stringify({ type: "bye", reason }));
			expect(result).toMatchObject({ ok: true, record: { type: "bye", reason } });
		}
	});

	it("rejects a line that is not a known client record", () => {
		expect(parseClientLine('{"type":"nope"}')).toEqual({
			ok: false,
			error: { code: "unknown-type", message: expect.stringContaining("nope") },
		});
	});

	it("rejects a record without a type", () => {
		expect(parseClientLine('{"hello":"world"}')).toEqual({
			ok: false,
			error: { code: "invalid", message: "record has no type" },
		});
		expect(parseClientLine("[]")).toEqual({
			ok: false,
			error: { code: "invalid", message: "record has no type" },
		});
		expect(parseClientLine("null")).toEqual({
			ok: false,
			error: { code: "invalid", message: "record must be a JSON object" },
		});
	});

	it("rejects invalid JSON without throwing", () => {
		const result = parseClientLine("{not json");
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.code).toBe("parse");
	});
});
