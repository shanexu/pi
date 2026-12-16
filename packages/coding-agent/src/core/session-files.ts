/** File operations on stored sessions that are not tied to a running session. */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { type SessionInfo, SessionManager } from "./session-manager.ts";

/** One stored session as the protocol's session list reports it. */
export interface StoredSession {
	path: string;
	id: string;
	cwd: string;
	name?: string;
	parentSessionPath?: string;
	created: string;
	modified: string;
	messageCount: number;
	firstMessage: string;
	allMessagesText: string;
}

/** Lists stored sessions for the current cwd or for all cwds, optionally in a custom session dir. */
export async function listStoredSessions(
	cwd: string,
	sessionDir: string | undefined,
	scope: "current" | "all",
): Promise<StoredSession[]> {
	const sessions =
		scope === "all" ? await SessionManager.listAll(sessionDir) : await SessionManager.list(cwd, sessionDir);
	return sessions.map(toStoredSession);
}

/** The fields of a SessionInfo the protocol's session list carries. */
export function toStoredSession(session: SessionInfo): StoredSession {
	const stored: StoredSession = {
		path: session.path,
		id: session.id,
		cwd: session.cwd,
		created: session.created.toISOString(),
		modified: session.modified.toISOString(),
		messageCount: session.messageCount,
		firstMessage: session.firstMessage,
		allMessagesText: session.allMessagesText,
	};
	if (session.name !== undefined) stored.name = session.name;
	if (session.parentSessionPath !== undefined) stored.parentSessionPath = session.parentSessionPath;
	return stored;
}

/** Renames a stored session by appending a session name entry to its file. */
export function renameStoredSession(sessionPath: string, name: string): void {
	const trimmed = name.trim();
	if (!trimmed) throw new Error("Session name cannot be empty");
	SessionManager.open(sessionPath).appendSessionInfo(trimmed);
}

/** Importing opens the file as a new session through the runtime; the runtime resolves the path itself. */
export async function importStoredSession(
	importSession: (path: string, cwdOverride?: string) => Promise<{ cancelled: boolean }>,
	path: string,
	cwdOverride?: string,
): Promise<{ cancelled: boolean }> {
	return importSession(path, cwdOverride);
}

/**
 * Delete a session file, trying the `trash` CLI first, then falling back to unlink
 */
export async function deleteSessionFile(
	sessionPath: string,
): Promise<{ ok: boolean; method: "trash" | "unlink"; error?: string }> {
	// Try `trash` first (if installed)
	const trashArgs = sessionPath.startsWith("-") ? ["--", sessionPath] : [sessionPath];
	const trashResult = spawnSync("trash", trashArgs, { encoding: "utf-8" });

	const getTrashErrorHint = (): string | null => {
		const parts: string[] = [];
		if (trashResult.error) {
			parts.push(trashResult.error.message);
		}
		const stderr = trashResult.stderr?.trim();
		if (stderr) {
			parts.push(stderr.split("\n")[0] ?? stderr);
		}
		if (parts.length === 0) return null;
		return `trash: ${parts.join(" · ").slice(0, 200)}`;
	};

	// If trash reports success, or the file is gone afterwards, treat it as successful
	if (trashResult.status === 0 || !existsSync(sessionPath)) {
		return { ok: true, method: "trash" };
	}

	// Fallback to permanent deletion
	try {
		await unlink(sessionPath);
		return { ok: true, method: "unlink" };
	} catch (err) {
		const unlinkError = err instanceof Error ? err.message : String(err);
		const trashErrorHint = getTrashErrorHint();
		const error = trashErrorHint ? `${unlinkError} (${trashErrorHint})` : unlinkError;
		return { ok: false, method: "unlink", error };
	}
}
