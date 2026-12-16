/**
 * Wire records for protocol v1: the server-to-client stream and the few records a client may send.
 */
import type { Command } from "./commands.ts";
import type { SessionEvent } from "./events.ts";
import type { ExtensionUIRequest, ExtensionUIResponse } from "./extension-ui.ts";
import type { SessionState } from "./snapshot.ts";

export const PROTOCOL_VERSION = 1;

export type ClientCapability = "extension-ui" | "terminal";
export type ServerCapability = "extension-ui" | "bash";

export interface HelloRecord {
	type: "hello";
	protocolVersion: number;
	client: { name: string; version: string };
	capabilities: ClientCapability[];
}
export interface CommandRecord {
	type: "command";
	id: string;
	command: Command;
}
export interface ExtensionUIResponseRecord {
	type: "extension_ui_response";
	id: string;
	response: ExtensionUIResponse;
}
export interface ClientByeRecord {
	type: "bye";
	reason: "detach" | "shutdown";
}
export type ClientRecord = HelloRecord | CommandRecord | ExtensionUIResponseRecord | ClientByeRecord;

export interface WelcomeRecord {
	type: "welcome";
	seq: number;
	protocolVersion: number;
	server: { name: string; version: string };
	/** The product title the terminal shows; absent in older servers that only sent the name. */
	appTitle?: string;
	session: { id: string; cwd: string; name?: string };
	blobsDir: string;
	capabilities: ServerCapability[];
}
export interface SnapshotRecord {
	type: "state_snapshot";
	seq: number;
	state: SessionState;
}
export interface ResponseRecord {
	type: "response";
	seq: number;
	id: string;
	command: string;
	success: boolean;
	data?: unknown;
	error?: string;
}
export interface EventRecord {
	type: "event";
	seq: number;
	event: SessionEvent;
}
export interface ExtensionUIRequestRecord {
	type: "extension_ui_request";
	seq: number;
	id: string;
	request: ExtensionUIRequest;
}
export interface ServerByeRecord {
	type: "bye";
	seq: number;
	reason: "busy" | "shutdown" | "protocol-mismatch" | "error";
	message?: string;
}
export interface ExtensionErrorRecord {
	type: "extension_error";
	seq: number;
	extensionPath: string;
	event: string;
	error: string;
	stack?: string;
}
export type ServerRecord =
	| WelcomeRecord
	| ExtensionErrorRecord
	| SnapshotRecord
	| ResponseRecord
	| EventRecord
	| ExtensionUIRequestRecord
	| ServerByeRecord;

/**
 * A server record before the server assigns its sequence number.
 *
 * `emit` owns the counter, so the code that builds a record does not have to know it.
 */
export type ServerRecordDraft = {
	[K in ServerRecord["type"]]: Omit<Extract<ServerRecord, { type: K }>, "seq">;
}[ServerRecord["type"]];

export type ParseResult =
	| { ok: true; record: ClientRecord }
	| { ok: false; error: { code: "parse" | "unknown-type" | "invalid"; message: string } };

/** One server record as an LF-terminated line; framing belongs here so no transport can forget it. */
export function serializeServerRecord(record: ServerRecord): string {
	return `${JSON.stringify(record)}\n`;
}

/** The single trust boundary for client input: everything on the wire is unknown until it passes here. */
export function parseClientLine(line: string): ParseResult {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch (error) {
		return { ok: false, error: { code: "parse", message: error instanceof Error ? error.message : String(error) } };
	}
	if (typeof value !== "object" || value === null) {
		return { ok: false, error: { code: "invalid", message: "record must be a JSON object" } };
	}
	const type = (value as { type?: unknown }).type;
	if (typeof type !== "string") {
		return { ok: false, error: { code: "invalid", message: "record has no type" } };
	}
	switch (type) {
		case "hello":
			return checkHello(value);
		case "command":
			return checkCommand(value);
		case "extension_ui_response":
			return checkExtensionUIResponse(value);
		case "bye":
			return { ok: true, record: value as ClientByeRecord };
		default:
			return { ok: false, error: { code: "unknown-type", message: `unknown client record type: ${type}` } };
	}
}

function checkHello(value: unknown): ParseResult {
	const record = value as Partial<HelloRecord>;
	if (typeof record.protocolVersion !== "number" || typeof record.client?.name !== "string") {
		return { ok: false, error: { code: "invalid", message: "hello needs protocolVersion and client.name" } };
	}
	return { ok: true, record: { ...record, capabilities: record.capabilities ?? [] } as HelloRecord };
}

function checkCommand(value: unknown): ParseResult {
	const record = value as Partial<CommandRecord>;
	if (typeof record.id !== "string" || typeof record.command?.type !== "string") {
		return { ok: false, error: { code: "invalid", message: "command needs id and command.type" } };
	}
	return { ok: true, record: record as CommandRecord };
}

function checkExtensionUIResponse(value: unknown): ParseResult {
	const record = value as Partial<ExtensionUIResponseRecord>;
	const response = record.response as Partial<ExtensionUIResponse> | undefined;
	if (
		typeof record.id !== "string" ||
		typeof response !== "object" ||
		response === null ||
		!("value" in response || "confirmed" in response || "cancelled" in response)
	) {
		return {
			ok: false,
			error: { code: "invalid", message: "extension_ui_response needs id and value, confirmed or cancelled" },
		};
	}
	return { ok: true, record: record as ExtensionUIResponseRecord };
}
