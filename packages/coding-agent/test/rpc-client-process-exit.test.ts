import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { RpcClient } from "../src/modes/rpc/rpc-client.ts";

const tempDirs: string[] = [];

function writeChildScript(contents: string): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-rpc-client-exit-"));
	tempDirs.push(dir);
	const path = join(dir, "child.mjs");
	writeFileSync(path, contents);
	return path;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("RpcClient child process failures", () => {
	test("rejects an in-flight request when the child process exits", async () => {
		// The handshake completes, then the child dies under an in-flight request.
		const client = new RpcClient({
			cliPath: writeChildScript(`
let inputs = 0;
process.stdin.on("data", () => {
	inputs += 1;
	if (inputs === 1) {
		process.stdout.write(JSON.stringify({
			type: "welcome",
			seq: 1,
			protocolVersion: 1,
			server: { name: "pi", version: "0.0.0" },
			session: { id: "s", cwd: process.cwd() },
			blobsDir: "/tmp",
			capabilities: [],
		}) + "\\n");
		return;
	}
	process.exit(43);
});
process.stdin.resume();
	`),
		});

		await client.start();

		await expect(client.getCommands()).rejects.toThrow(/Agent process exited \(code=43 signal=null\)/);
	});
});
