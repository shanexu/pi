/** The session list shape the selector works on, and its protocol conversion. */
import type { WireSessionInfo } from "@earendil-works/pi-protocol";

export interface SessionInfo {
	path: string;
	id: string;
	cwd: string;
	name?: string;
	parentSessionPath?: string;
	created: Date;
	modified: Date;
	messageCount: number;
	firstMessage: string;
	allMessagesText: string;
}

export type SessionListProgress = (loaded: number, total: number, partialSessions?: readonly SessionInfo[]) => void;

/** Converts a session list entry from the wire shape (ISO timestamp strings) to the selector's shape. */
export function sessionInfoFromWire(info: WireSessionInfo): SessionInfo {
	return {
		...info,
		created: new Date(info.created),
		modified: new Date(info.modified),
	};
}
