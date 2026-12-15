/**
 * Types a renderer needs from the host: how a Markdown surface is identified, and the shape of a
 * Markdown transform. The agent package re-exports these, so an extension author keeps one import.
 */

/** The surfaces a Markdown transform may run on. */
export type MarkdownMessageType = "user" | "assistant" | "assistant-thinking" | "custom" | "summary" | "changelog";

/** What a Markdown transform knows about the surface it is transforming. */
export interface MarkdownTransformContext {
	messageType: MarkdownMessageType;
	isStreaming: boolean;
	availableWidth: number;
	/** Persisted session-entry id. Undefined for live messages. */
	messageId?: string;
	/** Persisted session-entry ISO timestamp. Undefined for live messages. */
	timestamp?: string;
}

/** Rewrites Markdown before it is rendered. */
export type MarkdownTransformer = (markdown: string, context: MarkdownTransformContext) => string;

/** Animation settings for the working indicator; empty frames hide it. */
export interface WorkingIndicatorOptions {
	frames?: string[];
	intervalMs?: number;
}

/** A skill block parsed out of a user message. */
export interface ParsedSkillBlock {
	name: string;
	location: string;
	content: string;
	userMessage: string | undefined;
}
