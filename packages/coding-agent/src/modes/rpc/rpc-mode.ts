/**
 * RPC mode: the protocol from `@earendil-works/pi-protocol` over the process's stdin and stdout.
 *
 * The wire format is the same one `pi serve` speaks; only the pipe differs. A client sends `hello`,
 * receives `welcome` and a `state_snapshot`, then sends commands and receives events.
 */

import { VERSION } from "../../config.ts";
import type { AgentSessionRuntime } from "../../core/agent-session-runtime.ts";
import { defaultBlobStore } from "../../core/blob-store.ts";
import { flushRawStdout } from "../../core/output-guard.ts";
import { killTrackedDetachedChildren } from "../../utils/shell.ts";
import { SessionServer } from "../serve/session-server.ts";
import { attachStdioTransport } from "../serve/stdio-transport.ts";

// Re-export types for consumers
export type {
	RpcCommand,
	RpcExtensionUIRequest,
	RpcExtensionUIResponse,
	RpcResponse,
	RpcSessionState,
} from "./rpc-types.ts";

/**
 * Run in RPC mode.
 *
 * stdin carries protocol records; stdout carries the server's records. stdin ending, or the server
 * closing the connection, ends the session: the runtime is disposed once and the process exits.
 */
export async function runRpcMode(runtimeHost: AgentSessionRuntime): Promise<never> {
	let signalCount = 0;
	let shuttingDown = false;

	const server = new SessionServer({
		runtimeHost,
		server: { name: "pi", version: VERSION },
		blobs: defaultBlobStore(),
	});

	const closed = new Promise<string>((resolve) => {
		const transport = attachStdioTransport({
			onLine: (line) => server.receive(line),
			onClose: (reason) => resolve(reason),
		});
		server.attach(transport);
	});

	/** Dispose the runtime and exit. Runs once; a repeated signal during shutdown forces exit. */
	async function shutdown(exitCode: number, signal?: NodeJS.Signals): Promise<never> {
		if (shuttingDown) {
			if (signalCount > 1) process.exit(exitCode);
			return new Promise<never>(() => {});
		}
		shuttingDown = true;
		server.dispose();
		await runtimeHost.dispose();
		process.stdin.pause();
		if (signal !== "SIGTERM") {
			await flushRawStdout();
		}
		// dispose() only starts killing a running `bash` command, which on Windows loses the race with
		// exit. After the last await, so it also catches a shell spawned after the abort.
		killTrackedDetachedChildren();
		process.exit(exitCode);
	}

	for (const signal of ["SIGTERM", "SIGHUP"] as const) {
		const exitCode = signal === "SIGHUP" ? 129 : 143;
		// Handlers stay registered until exit: without one, a signal during shutdown would kill the
		// process before dispose() finishes (for example a pending MCP token refresh).
		process.on(signal, () => {
			signalCount++;
			killTrackedDetachedChildren();
			void shutdown(exitCode, signal);
		});
	}

	await closed;
	return shutdown(0);
}
