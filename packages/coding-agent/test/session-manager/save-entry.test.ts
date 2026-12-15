import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type CustomEntry, loadEntriesFromFile, SessionManager } from "../../src/core/session-manager.ts";

describe("SessionManager.saveCustomEntry", () => {
	it("saves custom entries and includes them in tree traversal", () => {
		const session = SessionManager.inMemory();

		// Save a message
		const msgId = session.appendMessage({ role: "user", content: "hello", timestamp: 1 });

		// Save a custom entry
		const customId = session.appendCustomEntry("my_data", { foo: "bar" });

		// Save another message
		const msg2Id = session.appendMessage({
			role: "assistant",
			content: [{ type: "text", text: "hi" }],
			api: "anthropic-messages",
			provider: "anthropic",
			model: "test",
			usage: {
				input: 1,
				output: 1,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 2,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp: 2,
		});

		// Custom entry should be in entries
		const entries = session.getEntries();
		expect(entries).toHaveLength(3);

		const customEntry = entries.find((e) => e.type === "custom") as CustomEntry;
		expect(customEntry).toBeDefined();
		expect(customEntry.customType).toBe("my_data");
		expect(customEntry.data).toEqual({ foo: "bar" });
		expect(customEntry.id).toBe(customId);
		expect(customEntry.parentId).toBe(msgId);

		// Tree structure should be correct
		const path = session.getBranch();
		expect(path).toHaveLength(3);
		expect(path[0].id).toBe(msgId);
		expect(path[1].id).toBe(customId);
		expect(path[2].id).toBe(msg2Id);

		// buildSessionContext should work (custom entries skipped in messages)
		const ctx = session.buildSessionContext();
		expect(ctx.messages).toHaveLength(2); // only message entries
	});
});

describe("SessionManager image blobs", () => {
	it("writes refs to the session file and loads base64 back", () => {
		const root = mkdtempSync(join(tmpdir(), "pi-session-blobs-"));
		const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = join(root, "agent");
		try {
			const session = SessionManager.create(root);
			const data = Buffer.alloc(4096, 3).toString("base64");
			session.appendMessage({
				role: "user",
				content: [
					{ type: "text", text: "what is this" },
					{ type: "image", data, mimeType: "image/png" },
				],
				timestamp: 1,
			});

			const file = session.getSessionFile();
			if (!file) throw new Error("session file not written");
			const raw = readFileSync(file, "utf8");
			expect(raw).toContain("blob:sha256:");
			expect(raw).not.toContain(data);

			const loaded = loadEntriesFromFile(file);
			expect(loaded[1]).toMatchObject({
				message: {
					content: [
						{ type: "text", text: "what is this" },
						{ type: "image", data, mimeType: "image/png" },
					],
				},
			});
			expect(readdirSync(join(root, "agent", "blobs"))).toHaveLength(1);
		} finally {
			if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("externalizes the images in a context edit's replacement and resolves them back", () => {
		const root = mkdtempSync(join(tmpdir(), "pi-session-blobs-"));
		const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = join(root, "agent");
		try {
			const session = SessionManager.create(root);
			const targetId = session.appendMessage({ role: "user", content: "look", timestamp: 1 });
			const data = Buffer.alloc(4096, 5).toString("base64");
			session.appendContextEdit(targetId, {
				content: [
					{ type: "text", text: "replaced" },
					{ type: "image", data, mimeType: "image/png" },
				],
			});

			const file = session.getSessionFile();
			if (!file) throw new Error("session file not written");
			const raw = readFileSync(file, "utf8");
			expect(raw).toContain("blob:sha256:");
			expect(raw).not.toContain(data);

			const loaded = loadEntriesFromFile(file);
			const edit = loaded.find((entry) => entry.type === "context_edit");
			expect(edit).toMatchObject({
				replacement: {
					content: [
						{ type: "text", text: "replaced" },
						{ type: "image", data, mimeType: "image/png" },
					],
				},
			});
		} finally {
			if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("forks a session with image references, not inlined bytes", () => {
		const root = mkdtempSync(join(tmpdir(), "pi-session-blobs-"));
		const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = join(root, "agent");
		try {
			const session = SessionManager.create(join(root, "source"));
			const data = Buffer.alloc(4096, 6).toString("base64");
			session.appendMessage({
				role: "user",
				content: [{ type: "image", data, mimeType: "image/png" }],
				timestamp: 1,
			});
			const sourceFile = session.getSessionFile();
			if (!sourceFile) throw new Error("session file not written");

			const forked = SessionManager.forkFrom(sourceFile, join(root, "target"));
			const forkFile = forked.getSessionFile();
			if (!forkFile) throw new Error("fork file not written");
			const raw = readFileSync(forkFile, "utf8");
			expect(raw).toContain("blob:sha256:");
			expect(raw).not.toContain(data);
			const loaded = loadEntriesFromFile(forkFile);
			expect(JSON.stringify(loaded)).toContain(data);
		} finally {
			if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
			rmSync(root, { recursive: true, force: true });
		}
	});
});
