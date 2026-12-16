/**
 * `pi serve`: owns the session and answers attached clients over a unix socket. The JSON line on
 * stdout is the only thing the process ever prints: clients speak over the socket.
 */
import { defaultSocketPath } from "@earendil-works/pi-protocol";
import type { ScrollViewScrollbar, WheelScrollLines } from "@earendil-works/pi-tui";
import { runAttachedClient } from "@earendil-works/pi-tui-client";
import { getAgentDir, VERSION } from "../../config.ts";
import type { AgentSessionRuntime } from "../../core/agent-session-runtime.ts";
import { defaultBlobStore } from "../../core/blob-store.ts";
import { writeRawStdout } from "../../core/output-guard.ts";
import { getToolPath } from "../../utils/tools-manager.ts";
import { SessionServer } from "./session-server.ts";
import { startSocketServer } from "./socket-transport.ts";

export interface AttachedServerOptions {
	/** Overrides the session's default socket path. */
	socketPath?: string;
	/** The directory the client reports as its own; the server keeps the session's. */
	cwd: string;
	/** The renderer the attached client draws with; regular when absent. */
	tuiMode?: "regular" | "fullscreen";
	/** Where the renderer writes its debug logs; the agent directory when absent. */
	logDirectory?: string;
	showHardwareCursor?: boolean;
	fullscreenCopyOnSelect?: boolean;
	fullscreenWheelScrollLines?: WheelScrollLines;
	fullscreenScrollbar?: ScrollViewScrollbar;
}

export interface ServeModeOptions {
	/** Overrides the session's default socket path. */
	socketPath?: string;
}

/**
 * Serves this session and runs the attaching terminal in the same process. Resolves with the client's exit
 * code once it detaches, after the socket and the protocol server are shut down.
 */
export async function runServerAttachedClient(
	runtimeHost: AgentSessionRuntime,
	options: AttachedServerOptions,
): Promise<number> {
	const session = runtimeHost.session;
	const socketPath = options.socketPath ?? defaultSocketPath(session.sessionId, getAgentDir());
	const server = new SessionServer({
		runtimeHost,
		server: { name: "pi", version: VERSION },
		blobs: defaultBlobStore(),
	});
	const socketServer = await startSocketServer({
		socketPath,
		onConnection: (connection) => {
			const accepted = server.attach(connection);
			connection.onClose(() => server.detach(connection));
			return (line) => {
				if (accepted) server.receive(line);
			};
		},
	});
	try {
		return await runAttachedClient({
			socketPath,
			cwd: options.cwd,
			tuiMode: options.tuiMode ?? "regular",
			logDirectory: options.logDirectory ?? getAgentDir(),
			agentDir: options.logDirectory ?? getAgentDir(),
			fdPath: getToolPath("fd"),
			showHardwareCursor: options.showHardwareCursor,
			fullscreenCopyOnSelect: options.fullscreenCopyOnSelect,
			fullscreenWheelScrollLines: options.fullscreenWheelScrollLines,
			fullscreenScrollbar: options.fullscreenScrollbar,
		});
	} finally {
		await server.dispose();
		await socketServer.close();
	}
}

/**
 * Serves until a signal arrives. Resolves after the socket is closed and the runtime disposed, which
 * only happens on SIGTERM/SIGINT; the caller exits with the signal's code.
 */
export async function runServeMode(runtimeHost: AgentSessionRuntime, options: ServeModeOptions = {}): Promise<never> {
	const session = runtimeHost.session;
	const socketPath = options.socketPath ?? defaultSocketPath(session.sessionId, getAgentDir());
	const server = new SessionServer({
		runtimeHost,
		server: { name: "pi", version: VERSION },
		blobs: defaultBlobStore(),
		// The client's shutdown is the operator's exit: the socket and the session go away with it.
		onClientShutdown: () => void shutdown(0),
	});
	const socketServer = await startSocketServer({
		socketPath,
		onConnection: (connection) => {
			const accepted = server.attach(connection);
			connection.onClose(() => server.detach(connection));
			return (line) => {
				if (accepted) server.receive(line);
			};
		},
	});

	// The launcher reads this line to learn where to attach; nothing else goes to stdout, which is
	// taken over in serve mode (console writes go to stderr).
	writeRawStdout(`${JSON.stringify({ socketPath, sessionId: session.sessionId })}\n`);

	const shutdown = async (exitCode: number): Promise<never> => {
		await server.dispose();
		await socketServer.close();
		await runtimeHost.dispose();
		process.exit(exitCode);
	};
	process.on("SIGTERM", () => void shutdown(143));
	process.on("SIGINT", () => void shutdown(130));
	return new Promise<never>(() => {});
}
