/**
 * Content-addressed store for session image bytes.
 *
 * Session entries keep images as `blob:sha256:<hex>` references so the JSONL file and the
 * attach snapshot do not carry base64. The bytes live once per content, under one directory.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ImageContent } from "@earendil-works/pi-ai";
import chalk from "chalk";
import { getAgentDir } from "../config.ts";

export const BLOB_REF_PREFIX = "blob:sha256:";

/** Base64 shorter than this stays inline: the reference would not save meaningful space. */
const INLINE_BASE64_LENGTH = 1024;

/** Exactly 64 lowercase hex characters. The capture group is safe to use as a path segment. */
const REF_PATTERN = /^blob:sha256:([0-9a-f]{64})$/;

export function isBlobRef(value: string): boolean {
	return REF_PATTERN.test(value);
}

/** Returns the blob name for a well-formed ref; undefined for anything else. */
export function parseBlobRef(ref: string): string | undefined {
	return REF_PATTERN.exec(ref)?.[1];
}

export class BlobStore {
	/** The directory blobs live in; a client that shares the machine reads references from here. */
	readonly dir: string;
	// Ref per externalized image object, so a snapshot does not rehash what it just wrote. Per store:
	// the same image in two directories needs a write in each.
	private readonly refs = new WeakMap<ImageContent, string>();
	private readonly warned = new Set<string>();
	private writes = 0;

	constructor(dir: string) {
		this.dir = dir;
	}

	/** Writes the bytes once and returns their reference. */
	put(data: Buffer): string {
		const hash = createHash("sha256").update(data).digest("hex");
		const target = join(this.dir, hash);
		if (existsSync(target)) return BLOB_REF_PREFIX + hash;
		mkdirSync(this.dir, { recursive: true, mode: 0o700 });
		// A unique temp name per write keeps concurrent writers from clobbering each other's file.
		const temp = join(this.dir, `.${hash}.${process.pid}.${++this.writes}.tmp`);
		writeFileSync(temp, data, { mode: 0o600 });
		renameSync(temp, target);
		return BLOB_REF_PREFIX + hash;
	}

	/** Reads the bytes for a reference, or undefined when the ref is malformed or the blob is gone. */
	get(ref: string): Buffer | undefined {
		const hash = parseBlobRef(ref);
		if (!hash) return undefined;
		const path = join(this.dir, hash);
		return existsSync(path) ? readFileSync(path) : undefined;
	}

	/** Replaces inline image data with a reference; small images and existing refs pass through. */
	externalize(content: ImageContent): ImageContent {
		if (isBlobRef(content.data)) return content;
		// A snapshot that runs twice must not hash the same image twice.
		const cached = this.refs.get(content);
		if (cached) return { ...content, data: cached };
		if (content.data.length < INLINE_BASE64_LENGTH) return content;
		const externalized = { ...content, data: this.put(Buffer.from(content.data, "base64")) };
		this.refs.set(content, externalized.data);
		this.refs.set(externalized, externalized.data);
		return externalized;
	}

	/** Replaces a reference with its base64 data; a missing blob leaves the content unchanged. */
	resolve(content: ImageContent): ImageContent {
		const hash = parseBlobRef(content.data);
		if (!hash) return content;
		const data = this.get(content.data);
		if (!data) {
			if (!this.warned.has(hash)) {
				this.warned.add(hash);
				// A session copied without its store still opens; the image is simply unavailable.
				console.error(chalk.yellow(`Warning: session image ${hash} is missing from ${this.dir}`));
			}
			return content;
		}
		return { ...content, data: data.toString("base64") };
	}

	/** The reference a previous externalize() produced for this object, without rehashing. */
	refOf(content: ImageContent): string | undefined {
		return this.refs.get(content);
	}
}

/** The store under the agent directory; session persistence and the attach snapshot share it. */
export function defaultBlobStore(): BlobStore {
	return new BlobStore(join(getAgentDir(), "blobs"));
}
