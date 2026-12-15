/**
 * `pi serve`: the subcommand starts a server, prints its socket path on stdout, answers an attach
 * handshake, and cleans the socket up on SIGTERM.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ServerRecord } from "@earendil-works/pi-protocol";
import { PROTOCOL_VERSION } from "@earendil-works/pi-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../../src/config.ts";

const cliPath = resolve(__dirname, "../../src/cli.ts");
const sourceResolverUrl = pathToFileURL(resolve(__dirname, "../../src/experimental/source-resolver.ts")).href;
const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fake provider so serve starts without credentials or network. */
function writeAgentDir(agentDir: string, projectDir: string): void {
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(projectDir, { recursive: true });
	writeFileSync(
		join(agentDir, "models.json"),
		JSON.stringify({
			providers: {
				fake: {
					baseUrl: "http://127.0.0.1:9/v1",
					api: "openai-completions",
					apiKey: "test",
					models: [{ id: "fake-model" }],
				},
			},
		}),
	);
	writeFileSync(
		join(agentDir, "settings.json"),
		JSON.stringify({ defaultProvider: "fake", defaultModel: "fake-model", enabledModels: ["fake/fake-model"] }),
	);
}

describe("pi serve", () => {
	it("serves a session over the printed socket path and unlinks it on SIGTERM", async () => {
		const tempRoot = mkdtempSync(join(tmpdir(), "pi-serve-"));
		tempDirs.push(tempRoot);
		const agentDir = join(tempRoot, "agent");
		const projectDir = join(tempRoot, "project");
		writeAgentDir(agentDir, projectDir);

		const child = spawn(process.execPath, ["--import", sourceResolverUrl, cliPath, "serve", "--no-session"], {
			cwd: projectDir,
			env: { ...process.env, [ENV_AGENT_DIR]: agentDir, PI_OFFLINE: "1" },
			stdio: ["pipe", "pipe", "pipe"],
		});
		const exited = new Promise<number | null>((resolveExit) => child.on("close", resolveExit));
		let stderr = "";
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString();
		});

		let stdout = "";
		const firstLine = await new Promise<string>((resolveLine, reject) => {
			const timer = setTimeout(
				() => reject(new Error(`no address line on stdout: ${stdout} stderr: ${stderr}`)),
				30_000,
			);
			child.stdout.on("data", (chunk: Buffer) => {
				stdout += chunk.toString();
				const newline = stdout.indexOf("\n");
				if (newline === -1) return;
				clearTimeout(timer);
				resolveLine(stdout.slice(0, newline));
			});
		});
		const address = JSON.parse(firstLine) as { socketPath: string; sessionId: string };
		expect(address.socketPath).toContain(address.sessionId);

		const records = await new Promise<ServerRecord[]>((resolveRecords, reject) => {
			const client = connect(address.socketPath);
			let buffer = "";
			const collected: ServerRecord[] = [];
			const timer = setTimeout(() => reject(new Error(`timed out with ${collected.length} records`)), 10_000);
			client.on("data", (chunk: Buffer) => {
				buffer += chunk.toString();
				for (let index = buffer.indexOf("\n"); index !== -1; index = buffer.indexOf("\n")) {
					collected.push(JSON.parse(buffer.slice(0, index)) as ServerRecord);
					buffer = buffer.slice(index + 1);
				}
				if (collected.length < 2) return;
				clearTimeout(timer);
				client.destroy();
				resolveRecords(collected);
			});
			client.write(
				`${JSON.stringify({
					type: "hello",
					protocolVersion: PROTOCOL_VERSION,
					client: { name: "test", version: "0.0.0" },
					capabilities: [],
				})}\n`,
			);
		});
		expect(records.map((record) => record.type)).toEqual(["welcome", "state_snapshot"]);

		child.kill("SIGTERM");
		expect(await exited).toBe(143);
		expect(existsSync(address.socketPath)).toBe(false);
	}, 60_000);
});
