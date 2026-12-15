/**
 * The stdio transport under `pi --mode rpc`: records on stdin, records on stdout, and the parent
 * owns the process, so stdin ending detaches rather than kills.
 */
import { takeOverStdout, waitForRawStdoutBackpressure, writeRawStdout } from "../../core/output-guard.ts";
import { attachJsonlLineReader } from "../rpc/jsonl.ts";
import type { SessionTransport } from "./transport.ts";

export interface StdioTransportOptions {
	/** Called once for each complete line, in order. */
	onLine: (line: string) => void;
	/** Called when the pipe ends: stdin ended, or the server closed the transport. */
	onClose: (reason: string) => void;
}

export interface StdioTransport extends SessionTransport {
	/** Stops reading stdin. Closing the transport calls it. */
	detach(): void;
}

/**
 * Attach the protocol to the process's own stdin and stdout.
 *
 * Only LF frames records: readline would also split on U+2028 and U+2029, which are legal inside
 * JSON strings. A partial last line without a newline is delivered on end, as JSONL permits.
 */
export function attachStdioTransport(options: StdioTransportOptions): StdioTransport {
	takeOverStdout();

	let reading = true;
	let ended = false;

	const stopReading = attachJsonlLineReader(process.stdin, (line) => options.onLine(line));

	const detach = () => {
		if (!reading) return;
		reading = false;
		stopReading();
		process.stdin.off("end", onEnd);
		process.stdin.pause();
	};

	const end = (reason: string) => {
		if (ended) return;
		ended = true;
		detach();
		options.onClose(reason);
	};

	const onEnd = () => end("stdin-ended");

	process.stdin.on("end", onEnd);
	process.stdin.resume();

	return {
		async send(line) {
			writeRawStdout(line);
			await waitForRawStdoutBackpressure();
		},
		close(reason) {
			end(reason);
		},
		detach,
	};
}
