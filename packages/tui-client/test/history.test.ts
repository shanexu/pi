/**
 * Input history persistence in the client's agent directory.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadInputHistory, saveInputHistory } from "../src/history.ts";

describe("input history", () => {
	const dirs: string[] = [];

	afterEach(() => {
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	it("round-trips history and caps it at 100 entries", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-history-"));
		dirs.push(dir);
		const path = join(dir, "nested", "input-history.json");
		const entries = Array.from({ length: 120 }, (_, index) => `prompt ${index}`);

		saveInputHistory(path, entries);

		expect(loadInputHistory(path)).toEqual(entries.slice(0, 100));
	});

	it("ignores missing and malformed history files", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-history-"));
		dirs.push(dir);
		const path = join(dir, "input-history.json");

		expect(loadInputHistory(path)).toEqual([]);
		writeFileSync(path, "{ not json");
		expect(loadInputHistory(path)).toEqual([]);
		writeFileSync(path, JSON.stringify(["first", 42, "  ", "second"]));
		expect(loadInputHistory(path)).toEqual(["first", "second"]);
	});
});
