/**
 * The byte pipe under the protocol.
 *
 * A socket and a test double both implement it; the server never touches a stream itself.
 */
export interface SessionTransport {
	/** Writes one serialized record; the promise settles when the peer can take more. */
	send(line: string): Promise<void>;
	/** Closes the pipe after its final record. The reason is for the transport's own logging. */
	close(reason: string): void;
}
