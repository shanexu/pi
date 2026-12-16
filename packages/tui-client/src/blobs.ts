/**
 * Reads the image bytes a server replaced with blob references (`blob:sha256:<hex>`) from the blob
 * directory its welcome announced, so a tool renderer can draw them. The server and the client share the
 * machine, so the file is read instead of sent; a byte string is kept per reference.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const BLOB_REF = /^blob:sha256:([0-9a-f]{64})$/;

/** One image block as content carries it on the wire; `data` may be base64 or a blob reference. */
export interface ImageLikeBlock {
	type: string;
	data?: string;
	mimeType?: string;
	text?: string;
}

export class BlobReader {
	private directory: string | undefined;
	private readonly cache = new Map<string, string | undefined>();

	/** Sets the blob directory the welcome record announced; a later session's welcome replaces it. */
	setDirectory(directory: string): void {
		this.directory = directory;
	}

	/** The base64 bytes for a reference, or undefined when the blob is malformed, missing or unreadable. */
	read(reference: string): string | undefined {
		if (this.cache.has(reference)) {
			return this.cache.get(reference);
		}
		const hash = BLOB_REF.exec(reference)?.[1];
		let data: string | undefined;
		if (hash !== undefined && this.directory !== undefined) {
			try {
				data = readFileSync(join(this.directory, hash)).toString("base64");
			} catch {
				// A session copied without its blob store still renders; the image simply stays unfilled.
				data = undefined;
			}
		}
		this.cache.set(reference, data);
		return data;
	}

	/** Replaces blob references in a content block list with base64; unreadable blocks pass through. */
	resolveContent<T extends ImageLikeBlock>(content: readonly T[]): T[] {
		let changed = false;
		const resolved = content.map((block) => {
			if (block.type !== "image" || typeof block.data !== "string") {
				return block;
			}
			const data = this.read(block.data);
			if (data === undefined) {
				return block;
			}
			changed = true;
			return { ...block, data };
		});
		return changed ? resolved : (content as T[]);
	}
}
