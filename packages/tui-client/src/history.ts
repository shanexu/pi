/**
 * Reads and writes the attached client's input history in its agent directory.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const MAX_HISTORY_ENTRIES = 100;

/** Reads newer-first input history; missing or malformed files yield an empty history. */
export function loadInputHistory(path: string): string[] {
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
		if (!Array.isArray(parsed)) return [];
		const entries: string[] = [];
		for (const entry of parsed) {
			if (typeof entry === "string" && entry.trim().length > 0) entries.push(entry);
			if (entries.length >= MAX_HISTORY_ENTRIES) break;
		}
		return entries;
	} catch {
		return [];
	}
}

/** Writes newer-first input history, dropping entries beyond the editor's limit. */
export function saveInputHistory(path: string, entries: readonly string[]): void {
	try {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, JSON.stringify(entries.slice(0, MAX_HISTORY_ENTRIES), null, 2));
	} catch {
		// History persistence is best effort; the editor keeps working without it.
	}
}
