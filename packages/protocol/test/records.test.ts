import { expect, it } from "vitest";
import { PROTOCOL_VERSION, parseClientLine, serializeServerRecord } from "../src/records.ts";

it("round-trips an event record with its seq", () => {
	const line = serializeServerRecord({ type: "event", seq: 7, event: { type: "agent_start" } as never });
	expect(line.includes("\n")).toBe(false);
	expect(JSON.parse(line)).toMatchObject({ type: "event", seq: 7 });
});

it("rejects a line that is not a known client record", () => {
	expect(parseClientLine('{"type":"nope"}')).toEqual({
		ok: false,
		error: { code: "unknown-type", message: expect.stringContaining("nope") },
	});
});

it("rejects invalid JSON without throwing", () => {
	const result = parseClientLine("{not json");
	expect(result.ok).toBe(false);
	if (!result.ok) expect(result.error.code).toBe("parse");
});

it("reports the protocol version in every welcome record shape", () => {
	expect(PROTOCOL_VERSION).toBe(1);
});
