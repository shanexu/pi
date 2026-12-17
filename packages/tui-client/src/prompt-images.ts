/**
 * Prompt image preprocessing and the editor marker helpers used to attach, display and remove
 * pending images before a prompt is submitted.
 */
import { readFileSync, statSync } from "node:fs";
import type { ImageContent } from "@earendil-works/pi-ai";
import { detectSupportedImageMimeType } from "./mime.ts";
import { loadPhoton } from "./photon.ts";
import { applyExifOrientation } from "./utils/exif-orientation.ts";

/** Maximum pixels per terminal cell used when scaling pasted or dropped images. */
const PIXELS_PER_CELL = 10;
/** Upper bound for a single prepared prompt image. */
const MAX_IMAGE_DIMENSION = 2000;
/** Base64 budget kept below common provider request limits. */
const MAX_BASE64_BYTES = 4.5 * 1024 * 1024;
const MARKER_PATTERN = /\[Image #(\d+)\]/g;

export interface PreparedPromptImage {
	data: string;
	mimeType: string;
	width: number;
	height: number;
}

/** Parses the image ids referenced by markers in editor text. */
export function imageMarkerIds(text: string): Set<number> {
	const ids = new Set<number>();
	for (const match of text.matchAll(MARKER_PATTERN)) {
		const id = Number(match[1]);
		if (Number.isSafeInteger(id)) ids.add(id);
	}
	return ids;
}

/** Removes image markers from prompt text and returns the cleaned text plus the referenced ids in order. */
export function extractImageMarkers(text: string): { message: string; ids: number[] } {
	const ids: number[] = [];
	const seen = new Set<number>();
	for (const match of text.matchAll(MARKER_PATTERN)) {
		const id = Number(match[1]);
		if (!Number.isSafeInteger(id) || seen.has(id)) continue;
		seen.add(id);
		ids.push(id);
	}
	return {
		message: text
			.replace(MARKER_PATTERN, "")
			.replace(/[ \t]+\n/g, "\n")
			.trim(),
		ids,
	};
}

/** Reads a file path's bytes when it is a supported image. */
export function readImageFile(path: string): { bytes: Uint8Array; mimeType: string } | null {
	try {
		if (!statSync(path).isFile()) return null;
		const bytes = readFileSync(path);
		const mimeType = detectSupportedImageMimeType(bytes);
		return mimeType === null ? null : { bytes, mimeType };
	} catch {
		return null;
	}
}

/**
 * Extracts existing image file paths from pasted or dropped text. Returns null when the text is not exclusively
 * image paths, so ordinary pasted text still lands in the editor.
 */
export function parseImageFilePaths(text: string): string[] | null {
	const trimmed = text.trim();
	if (!trimmed) return null;
	const rawPaths: string[] = [];
	for (const line of trimmed.split(/\r?\n/)) {
		const lineTrimmed = line.trim();
		if (!lineTrimmed) continue;
		if (/^(['"]).*\1$/.test(lineTrimmed)) {
			rawPaths.push(lineTrimmed.slice(1, -1));
			continue;
		}
		rawPaths.push(lineTrimmed);
	}
	if (rawPaths.length === 0) return null;
	if (!rawPaths.every((path) => readImageFile(path) !== null)) return null;
	return rawPaths;
}

/** Decodes, orients and scales an image for a prompt, converting unsupported formats to PNG. */
export async function preparePromptImage(
	bytes: Uint8Array,
	mimeType: string,
	imageWidthCells: number,
): Promise<PreparedPromptImage> {
	const maxWidth = Math.max(1, imageWidthCells * PIXELS_PER_CELL);
	const photon = await loadPhoton();
	if (photon !== null) {
		let image: ReturnType<typeof photon.PhotonImage.new_from_byteslice> | undefined;
		try {
			const raw = photon.PhotonImage.new_from_byteslice(bytes);
			image = applyExifOrientation(photon, raw, bytes);
			if (image !== raw) raw.free();
			const width = image.get_width();
			const height = image.get_height();
			const oriented = image !== raw;
			const needsResize = width > maxWidth || Math.max(width, height) > MAX_IMAGE_DIMENSION;
			const inputBase64Size = Math.ceil(bytes.byteLength / 3) * 4;
			if (!oriented && !needsResize && inputBase64Size < MAX_BASE64_BYTES && mimeType !== "image/bmp") {
				return { data: Buffer.from(bytes).toString("base64"), mimeType, width, height };
			}
			let targetWidth = width;
			let targetHeight = height;
			const widthLimit = Math.min(maxWidth, MAX_IMAGE_DIMENSION);
			if (targetWidth > widthLimit) {
				targetHeight = Math.max(1, Math.round((targetHeight * widthLimit) / targetWidth));
				targetWidth = widthLimit;
			}
			if (targetHeight > MAX_IMAGE_DIMENSION) {
				targetWidth = Math.max(1, Math.round((targetWidth * MAX_IMAGE_DIMENSION) / targetHeight));
				targetHeight = MAX_IMAGE_DIMENSION;
			}
			const output =
				targetWidth === width && targetHeight === height
					? image
					: photon.resize(image, targetWidth, targetHeight, photon.SamplingFilter.Lanczos3);
			try {
				const png = output.get_bytes();
				const jpeg = mimeType === "image/jpeg" || mimeType === "image/webp" ? output.get_bytes_jpeg(85) : null;
				const useJpeg = jpeg !== null && jpeg.byteLength < png.byteLength;
				const encoded = useJpeg ? jpeg : png;
				return {
					data: Buffer.from(encoded).toString("base64"),
					mimeType: useJpeg ? "image/jpeg" : "image/png",
					width: targetWidth,
					height: targetHeight,
				};
			} finally {
				if (output !== image) output.free();
			}
		} catch {
			// Fall back to passing through the original bytes.
		} finally {
			image?.free();
		}
	}
	return { data: Buffer.from(bytes).toString("base64"), mimeType, width: 0, height: 0 };
}

/** Builds the prompt image payload. */
export function toImageContent(prepared: PreparedPromptImage): ImageContent {
	return { type: "image", data: prepared.data, mimeType: prepared.mimeType };
}
