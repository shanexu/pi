/**
 * Where a session server listens. Session ids become file names, so they are the one untrusted input here.
 */
export function defaultSocketPath(sessionId: string, agentDir: string): string {
	if (!/^[A-Za-z0-9._-]+$/.test(sessionId)) {
		throw new Error(`invalid session id for a socket path: ${sessionId}`);
	}
	const runtimeDir = process.env.XDG_RUNTIME_DIR;
	const dir = runtimeDir ? `${runtimeDir}/pi` : `${agentDir}/run`;
	return `${dir}/${sessionId}.sock`;
}
