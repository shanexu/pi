/**
 * The command handler is a behavior-preserving extraction of the RPC switch, so these tests pin
 * the outcome shapes the transports translate into responses.
 */
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { type CommandContext, dispatchCommand } from "../../src/modes/serve/command-handler.ts";
import { createHarness, type Harness } from "../suite/harness.ts";

describe("dispatchCommand", () => {
	let harness: Harness | undefined;

	afterEach(() => {
		harness?.cleanup();
		harness = undefined;
	});

	const context = (h: Harness, work: Promise<unknown>[] = []): CommandContext => ({
		// The runtime operations commands call; none of these tests reaches the real runtime.
		runtimeHost: {
			newSession: async () => ({ cancelled: false }),
			fork: async () => ({ selectedText: "", cancelled: false }),
			switchSession: async () => ({ cancelled: false }),
		},
		getSession: () => h.session,
		trackWork: (promise) => void work.push(promise),
	});

	it("reports unknown commands instead of throwing", async () => {
		harness = await createHarness();

		const outcome = await dispatchCommand(context(harness), { type: "nope" } as never);

		expect(outcome).toEqual({ kind: "unknown", type: "nope" });
	});

	it("resolves a prompt reply through reply-later after preflight", async () => {
		harness = await createHarness();
		harness.setResponses([fauxAssistantMessage("hello")]);
		const work: Promise<unknown>[] = [];

		const outcome = await dispatchCommand(context(harness, work), { id: "1", type: "prompt", message: "hi" });

		expect(outcome.kind).toBe("reply-later");
		if (outcome.kind !== "reply-later") return;
		const reply = await outcome.reply;
		expect(reply.error).toBeUndefined();
		expect(reply.data).toMatchObject({ disposition: expect.any(String) });
		expect(work).toHaveLength(1);
	});

	it("answers get_footer with the footer state", async () => {
		harness = await createHarness();

		const outcome = await dispatchCommand(context(harness), { id: "footer", type: "get_footer" });

		expect(outcome.kind).toBe("reply");
		if (outcome.kind !== "reply") return;
		expect(outcome.data).toMatchObject({
			thinkingLevel: "off",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
			autoCompactEnabled: true,
		});
	});

	it("answers a reply command with its data", async () => {
		harness = await createHarness();

		const outcome = await dispatchCommand(context(harness), { id: "2", type: "get_state" });

		expect(outcome.kind).toBe("reply");
		if (outcome.kind !== "reply") return;
		expect(outcome.data).toMatchObject({ sessionId: harness.session.sessionId, isStreaming: false });
	});

	it("answers a rejected command with an error", async () => {
		harness = await createHarness();

		const outcome = await dispatchCommand(context(harness), { id: "3", type: "set_session_name", name: "  " });

		expect(outcome).toEqual({ kind: "error", error: "Session name cannot be empty" });
	});
});
