import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BlobStore, isBlobRef, parseBlobRef } from "../src/core/blob-store.ts";

const dirs: string[] = [];

function newDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-blob-"));
	dirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	vi.restoreAllMocks();
});

describe("BlobStore", () => {
	it("writes a reused image into each store's own directory", () => {
		const image = { type: "image" as const, data: Buffer.alloc(4096, 4).toString("base64"), mimeType: "image/png" };
		const firstDir = newDir();
		const secondDir = newDir();
		const first = new BlobStore(firstDir);
		const second = new BlobStore(secondDir);

		const firstRef = first.externalize(image);
		const secondRef = second.externalize(image);

		expect(firstRef).toEqual(secondRef);
		expect(readdirSync(firstDir)).toHaveLength(1);
		expect(readdirSync(secondDir)).toHaveLength(1);
		expect(second.resolve(secondRef).data).toBe(image.data);
	});

	it("dedupes by content and validates refs", () => {
		const dir = newDir();
		const store = new BlobStore(dir);
		const bytes = Buffer.alloc(4096, 7);

		expect(store.put(bytes)).toBe(store.put(bytes));
		expect(readdirSync(dir)).toHaveLength(1);
		expect(parseBlobRef("blob:sha256:../../etc/passwd")).toBeUndefined();
		expect(parseBlobRef("blob:sha256:ABCDEF")).toBeUndefined();
		expect(isBlobRef(store.put(bytes))).toBe(true);
	});

	it("leaves tiny images inline and round-trips large ones", () => {
		const store = new BlobStore(newDir());
		const smallBase64 = Buffer.alloc(64, 1).toString("base64");
		const bigBase64 = Buffer.alloc(4096, 2).toString("base64");

		expect(store.externalize({ type: "image", data: smallBase64, mimeType: "image/png" }).data).toBe(smallBase64);

		const big = store.externalize({ type: "image", data: bigBase64, mimeType: "image/png" });
		expect(big.data.startsWith("blob:sha256:")).toBe(true);
		expect(store.refOf(big)).toBe(big.data);
		expect(store.resolve(big)).toEqual({ type: "image", data: bigBase64, mimeType: "image/png" });
	});

	it("keeps an image as is when its blob is missing", () => {
		const store = new BlobStore(newDir());
		const warn = vi.spyOn(console, "error").mockImplementation(() => {});
		const missing = { type: "image" as const, data: `blob:sha256:${"a".repeat(64)}`, mimeType: "image/png" };

		expect(store.resolve(missing)).toBe(missing);
		expect(warn).toHaveBeenCalledTimes(1);
	});
});
