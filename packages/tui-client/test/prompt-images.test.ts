/**
 * Prompt image marker parsing, image file detection and Photon-based preparation.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadPhoton } from "../src/photon.ts";
import {
	extractImageMarkers,
	imageMarkerIds,
	parseImageFilePaths,
	preparePromptImage,
	readImageFile,
} from "../src/prompt-images.ts";

describe("prompt images", () => {
	const dirs: string[] = [];

	afterEach(() => {
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	it("extracts unique image ids and strips markers from prompt text", () => {
		const text = "first [Image #2] and second [Image #1] again [Image #2]";
		expect([...imageMarkerIds(text)]).toEqual([2, 1]);
		expect(extractImageMarkers(text)).toEqual({
			message: "first  and second  again",
			ids: [2, 1],
		});
	});

	it("recognizes dropped or pasted image file paths", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-images-"));
		dirs.push(dir);
		const imagePath = join(dir, "shot.png");
		const textPath = join(dir, "notes.txt");
		// 1x1 transparent PNG.
		const png = Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
			"base64",
		);
		writeFileSync(imagePath, png);
		writeFileSync(textPath, "not an image");

		expect(readImageFile(imagePath)?.mimeType).toBe("image/png");
		expect(readImageFile(textPath)).toBeNull();
		expect(parseImageFilePaths(`"${imagePath}"`)).toEqual([imagePath]);
		expect(parseImageFilePaths(imagePath)).toEqual([imagePath]);
		expect(parseImageFilePaths(textPath)).toBeNull();
		expect(parseImageFilePaths("hello world")).toBeNull();
	});

	it("scales wide images to the configured cell width", async () => {
		const photon = await loadPhoton();
		expect(photon).not.toBeNull();
		if (photon === null) return;
		const width = 20;
		const height = 10;
		const pixels = new Uint8Array(width * height * 4).fill(255);
		const image = new photon.PhotonImage(pixels, width, height);
		const bytes = image.get_bytes();
		image.free();

		const prepared = await preparePromptImage(bytes, "image/png", 1);

		expect(prepared.width).toBe(10);
		expect(prepared.height).toBe(5);
		expect(prepared.mimeType).toBe("image/png");
		expect(Buffer.from(prepared.data, "base64").byteLength).toBeGreaterThan(0);
	});
});
