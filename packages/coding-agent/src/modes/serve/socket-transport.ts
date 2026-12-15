/**
 * The unix socket transport: one JSONL stream per connection, a stale socket file replaced only
 * after a probe proves no server is listening, and records written in order under backpressure.
 */
import { access, chmod, mkdir, unlink } from "node:fs/promises";
import { connect, createServer as createNetServer, type Socket } from "node:net";
import { dirname } from "node:path";
import { attachJsonlLineReader } from "../rpc/jsonl.ts";
import type { SessionTransport } from "./transport.ts";

/** A client connection, plus the close notification the server needs to let a new client attach. */
export interface SocketConnection extends SessionTransport {
	onClose(listener: () => void): void;
}

/** The listening socket; `close` stops accepting, drops connections and unlinks the path. */
export interface SocketServer {
	readonly socketPath: string;
	close(): Promise<void>;
}

export interface SocketServerOptions {
	socketPath: string;
	/** Called once per connection; the returned function receives that connection's lines. */
	onConnection: (connection: SocketConnection) => (line: string) => void;
}

class UnixSocketTransport implements SocketConnection {
	private readonly socket: Socket;
	private readonly closeListeners: Array<() => void> = [];
	private closed = false;
	/** Writes are chained so a record never interleaves with the one before it. */
	private writes: Promise<void> = Promise.resolve();

	constructor(socket: Socket) {
		this.socket = socket;
		socket.on("error", () => {});
		socket.on("close", () => this.notifyClosed());
	}

	send(line: string): Promise<void> {
		this.writes = this.writes.then(() => this.write(line));
		return this.writes;
	}

	close(_reason: string): void {
		if (this.closed) return;
		this.closed = true;
		this.socket.end();
	}

	onClose(listener: () => void): void {
		this.closeListeners.push(listener);
	}

	/** Settles once the socket took the line or closed under it; a dead peer is not an error here. */
	private write(line: string): Promise<void> {
		const socket = this.socket;
		if (socket.destroyed) return Promise.resolve();
		return new Promise<void>((resolve) => {
			const done = () => {
				socket.off("drain", done);
				socket.off("error", done);
				resolve();
			};
			if (socket.write(line)) return resolve();
			socket.once("drain", done);
			socket.once("error", done);
		});
	}

	private notifyClosed(): void {
		for (const listener of this.closeListeners.splice(0)) listener();
	}
}

/**
 * Starts listening on `socketPath`. A path left behind by a killed server is unlinked; a live
 * server on it is an error, so two sessions never share a name.
 */
export async function startSocketServer(options: SocketServerOptions): Promise<SocketServer> {
	const { socketPath } = options;
	await mkdir(dirname(socketPath), { recursive: true, mode: 0o700 });
	await removeStaleSocket(socketPath);

	const connections = new Set<UnixSocketTransport>();
	const server = createNetServer((socket) => {
		const transport = new UnixSocketTransport(socket);
		connections.add(transport);
		transport.onClose(() => connections.delete(transport));
		const handleLine = options.onConnection(transport);
		const stopReading = attachJsonlLineReader(socket, handleLine);
		transport.onClose(stopReading);
		socket.on("end", () => transport.close("client-ended"));
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(socketPath, () => {
			server.off("error", reject);
			resolve();
		});
	});
	await chmod(socketPath, 0o600);

	return {
		socketPath,
		async close(): Promise<void> {
			await new Promise<void>((resolve) => server.close(() => resolve()));
			for (const connection of connections) connection.close("server-closed");
			await unlink(socketPath).catch(() => {});
		},
	};
}

/** Probes the path: a server that answers is live, anything else is a leftover file to replace. */
async function removeStaleSocket(socketPath: string): Promise<void> {
	const exists = await access(socketPath).then(
		() => true,
		() => false,
	);
	if (!exists) return;
	const live = await new Promise<boolean>((resolve) => {
		const probe = connect(socketPath);
		probe.once("connect", () => {
			probe.destroy();
			resolve(true);
		});
		probe.once("error", () => resolve(false));
	});
	if (live) throw new Error(`Another session server is already listening on ${socketPath}`);
	await unlink(socketPath);
}
