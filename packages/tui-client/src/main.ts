/**
 * The attached client's terminal: it renders the folded state, sends what the user types, and exits with the
 * code that says why the attachment ended.
 */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ImageContent } from "@earendil-works/pi-ai";
import type { Component, ScrollViewScrollbar, Terminal, WheelScrollLines } from "@earendil-works/pi-tui";
import {
	CombinedAutocompleteProvider,
	Container,
	isViewportTUI,
	ProcessTerminal,
	Spacer,
	Text,
} from "@earendil-works/pi-tui";
import { createChatViewport } from "./chat-viewport.ts";
import { AttachClient, type ClientIdentity } from "./client.ts";
import { copyToClipboard, readClipboardText } from "./clipboard.ts";
import { readClipboardImage } from "./clipboard-image.ts";
import { CLIENT_SLASH_COMMANDS, type CommandHost, executeCommand, parseCommandInput } from "./commands/index.ts";
import { AssistantMessageComponent } from "./components/assistant-message.ts";
import { UserMessageComponent } from "./components/user-message.ts";
import { ClientEditor } from "./editor.ts";
import { handleExtensionUIRequest } from "./extension-ui.ts";
import { createInteractiveTui } from "./renderer.ts";
import type { RenderState, RenderTool } from "./state.ts";
import { initTheme, theme } from "./theme/theme.ts";

/** Everything a launcher tells the client before it dials. */
export interface RunAttachedClientOptions {
	socketPath: string;
	cwd: string;
	/** The renderer to draw with; the launcher resolves it from `--tui-mode` and the settings. */
	tuiMode: "regular" | "fullscreen";
	/** Where the renderer writes its debug logs. */
	logDirectory: string;
	client?: ClientIdentity;
	/** A terminal the caller owns, such as one that captures output in tests. */
	terminal?: Terminal;
	/** The `fd` binary that backs `@` completion; absent when the launcher found none. */
	fdPath?: string | null;
	showHardwareCursor?: boolean;
	fullscreenCopyOnSelect?: boolean;
	fullscreenWheelScrollLines?: WheelScrollLines;
	fullscreenScrollbar?: ScrollViewScrollbar;
	signal?: AbortSignal;
}

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_BUSY = 2;
const EXIT_PROTOCOL = 3;

/**
 * Runs one attachment until the user detaches or the server ends it. Returns the process exit code: 0 for a
 * clean end, 2 when another client holds the session, 3 for a protocol mismatch, 1 for anything else.
 */
export async function runAttachedClient(options: RunAttachedClientOptions): Promise<number> {
	initTheme(undefined, false);
	const client = new AttachClient({
		socketPath: options.socketPath,
		client: options.client ?? { name: "pi attach", version: "0" },
	});
	let exitCode = EXIT_OK;
	let finish: (() => void) | undefined;
	const ended = new Promise<void>((resolve) => {
		finish = resolve;
	});

	const tui = createInteractiveTui({
		tuiMode: options.tuiMode,
		showHardwareCursor: options.showHardwareCursor ?? false,
		logDirectory: options.logDirectory,
		terminal: options.terminal ?? new ProcessTerminal(),
		onRightClickPaste: () => {
			void pasteImageFromClipboard();
		},
		fullscreenCopyOnSelect: options.fullscreenCopyOnSelect,
		fullscreenWheelScrollLines: options.fullscreenWheelScrollLines,
	});
	const transcript = new Container();
	const extensionStatus = new Container();
	const widgetsAbove = new Container();
	const widgetsBelow = new Container();
	const status = new Text("");
	const sessionCommands = new Set<string>();
	const pendingImages: ImageContent[] = [];
	const addNote = (text: string): void => {
		transcript.addChild(new Text(theme.fg("muted", text)));
		tui.requestRender();
	};
	const editor = new ClientEditor(tui, {
		onPrompt: (text) => {
			void handleSubmission(text);
		},
		onPasteImage: () => {
			void pasteImageFromClipboard();
		},
		onAbort: () => client.send({ type: "abort" }),
		onDetach: () => {
			client.close();
			finish?.();
		},
	});
	if (isViewportTUI(tui)) {
		// The fullscreen renderer shows a scrollable transcript above a docked input area instead of the main-screen
		// scrollback, so the same containers are laid out by a viewport that owns the layout.
		const viewport = createChatViewport({
			document: transcript,
			pendingMessages: new Container(),
			status: extensionStatus,
			editor,
			footer: status,
			widgetsAbove,
			widgetsBelow,
			scrollbar: options.fullscreenScrollbar ?? "auto",
			scrollbarTrackStyle: (text) => theme.fg("scrollbarTrack", text),
			scrollbarThumbStyle: (text) => theme.fg("scrollbarThumb", text),
		});
		tui.setLayoutRoot(viewport.root);
	} else {
		const root = new Container();
		root.addChild(widgetsAbove);
		root.addChild(transcript);
		root.addChild(new Spacer(1));
		root.addChild(editor);
		root.addChild(widgetsBelow);
		root.addChild(extensionStatus);
		root.addChild(status);
		tui.addChild(root);
	}
	tui.setFocus(editor);

	const statusRows = new Map<string, Text>();
	const widgetRows = new Map<string, { text: Text; placement: "aboveEditor" | "belowEditor" }>();
	const host: CommandHost = {
		call: async (command) => {
			const response = await client.request(command);
			if (!response.success) {
				throw new Error(response.error ?? `${command.type} failed`);
			}
			return response.data;
		},
		send: (command) => client.send(command),
		sessionCommands: () => sessionCommands,
		copyText: async (text) => {
			try {
				await copyToClipboard(text);
				return true;
			} catch {
				return false;
			}
		},
		detach: () => {
			client.close();
			finish?.();
		},
	};
	const slots = {
		setStatus: (key: string, text: string | undefined) => {
			if (text === undefined) {
				const row = statusRows.get(key);
				if (row !== undefined) extensionStatus.removeChild(row);
				statusRows.delete(key);
			} else {
				let row = statusRows.get(key);
				if (row === undefined) {
					row = new Text("");
					statusRows.set(key, row);
					extensionStatus.addChild(row);
				}
				row.setText(theme.fg("muted", text));
			}
			tui.requestRender();
		},
		setWidget: (key: string, lines: string[] | undefined, placement: "aboveEditor" | "belowEditor") => {
			const container = placement === "aboveEditor" ? widgetsAbove : widgetsBelow;
			if (lines === undefined) {
				const row = widgetRows.get(key);
				if (row !== undefined) container.removeChild(row.text);
				widgetRows.delete(key);
			} else {
				let row = widgetRows.get(key);
				if (row === undefined || row.placement !== placement) {
					if (row !== undefined) container.removeChild(row.text);
					const text = new Text("");
					row = { text, placement };
					container.addChild(text);
					widgetRows.set(key, row);
				}
				row.text.setText(lines.join("\n"));
			}
			tui.requestRender();
		},
		setTitle: (title: string) => tui.terminal.setTitle(title),
		notify: (message: string, type: "info" | "warning" | "error" | undefined) => {
			const line = new Text(
				theme.fg(type === "error" ? "error" : type === "warning" ? "warning" : "muted", message),
			);
			extensionStatus.addChild(line);
			setTimeout(() => {
				extensionStatus.removeChild(line);
				tui.requestRender();
			}, 5000).unref?.();
			tui.requestRender();
		},
		setEditorText: (text: string) => editor.setText(text),
	};
	/** Sends a submission through the command layer; only prompts reach the session as prompts. */
	async function handleSubmission(text: string): Promise<void> {
		editor.addToHistory(text);
		const outcome = await executeCommand(parseCommandInput(text), host);
		if (outcome.kind === "prompt") {
			const images = pendingImages.splice(0, pendingImages.length);
			client.send({ type: "prompt", message: outcome.text, ...(images.length > 0 ? { images } : {}) });
			return;
		}
		if (outcome.kind === "detach") {
			host.detach();
			return;
		}
		if (outcome.text !== undefined) {
			addNote(outcome.text);
		}
	}

	/** Ctrl+V: an image joins the next prompt, plain text lands in the editor. */
	async function pasteImageFromClipboard(): Promise<void> {
		const image = await readClipboardImage();
		if (image === null) {
			const text = await readClipboardText();
			if (text !== null && text.length > 0) {
				editor.insertTextAtCursor(text);
				tui.requestRender();
			}
			return;
		}
		pendingImages.push({
			type: "image",
			data: Buffer.from(image.bytes).toString("base64"),
			mimeType: image.mimeType,
		});
		editor.insertTextAtCursor(`[Image #${pendingImages.length}] `);
		tui.requestRender();
	}

	/** Reads the session's own commands and gives the editor completion for them and the built-ins. */
	async function primeCompletion(): Promise<void> {
		let commands: Array<{ name: string; description?: string; argumentHint?: string }> = [];
		try {
			commands = readSessionCommands(await host.call({ type: "get_commands" }));
		} catch {
			// A session that cannot list commands still completes the client's built-ins.
		}
		for (const command of commands) {
			sessionCommands.add(command.name);
		}
		const builtins = CLIENT_SLASH_COMMANDS.filter((command) => command.supported).map((command) => ({
			name: command.name,
			description: command.description,
			...(command.argumentHint === undefined ? {} : { argumentHint: command.argumentHint }),
		}));
		const provider = new CombinedAutocompleteProvider(
			[...builtins, ...commands],
			client.current?.session.session.cwd ?? options.cwd,
			options.fdPath ?? null,
		);
		editor.setAutocompleteProvider(provider);
	}

	const view = new TranscriptView(transcript);
	client.onState((next) => {
		view.update(next);
		status.setText(
			[
				next.session.model ? `${next.session.model.provider}/${next.session.model.id}` : "no model",
				next.session.thinkingLevel === "off" ? "no thinking" : next.session.thinkingLevel,
				next.session.isStreaming ? "streaming" : "idle",
				next.queue.steering.length + next.queue.followUp.length > 0 ? "queued" : "",
			]
				.filter((part) => part.length > 0)
				.map((part) => theme.fg("muted", part))
				.join(theme.fg("muted", " · ")),
		);
		tui.requestRender();
	});
	client.onRecord((record) => {
		if (record.type !== "extension_ui_request") {
			return;
		}
		void handleExtensionUIRequest(tui, record.request, slots).then((response) => {
			if (response !== undefined) {
				client.sendExtensionUIResponse(record.id, response);
			}
		});
	});
	client.onClose((close) => {
		if (close.bye?.reason === "busy") {
			process.stderr.write(`${close.bye.message ?? "the session has another client attached"}\n`);
			exitCode = EXIT_BUSY;
		} else if (close.bye?.reason === "protocol-mismatch") {
			process.stderr.write(`${close.bye.message ?? "protocol version mismatch"}\n`);
			exitCode = EXIT_PROTOCOL;
		} else if (close.bye === undefined && (close.error !== undefined || exitCode === EXIT_OK)) {
			if (close.error !== undefined) {
				process.stderr.write(`${close.error.message}\n`);
				exitCode = EXIT_FAILED;
			}
		}
		tui.stop();
		finish?.();
	});
	options.signal?.addEventListener("abort", () => {
		client.close();
		finish?.();
	});

	try {
		await client.connect();
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		process.stderr.write(`${message}\n`);
		return message.includes("refused the attach") ? EXIT_BUSY : EXIT_FAILED;
	}
	tui.start();
	await primeCompletion();
	await ended;
	tui.stop();
	return exitCode;
}

/** Keeps one component per transcript entries so a streaming message updates in place. */
class TranscriptView {
	private readonly container: Container;
	private readonly entryComponents = new Map<string, Component>();
	private readonly toolComponents = new Map<string, Text>();
	private streaming?: { id: string; component: AssistantMessageComponent };
	private liveUserStamp?: number;

	constructor(container: Container) {
		this.container = container;
	}

	update(state: RenderState): void {
		for (const entry of state.session.entries) {
			if (this.entryComponents.has(entry.id)) {
				continue;
			}
			const component = entry.type === "message" ? messageComponent(entry.message, entry.id) : undefined;
			if (component === undefined) {
				continue;
			}
			this.entryComponents.set(entry.id, component);
			this.container.addChild(component);
		}
		const tail = state.messages.at(-1);
		this.updateLiveUser(tail, state);
		if (tail !== undefined && tail.role === "assistant") {
			if (this.isPersisted(tail, state)) {
				this.dropStreaming();
			} else {
				this.updateStreaming(tail);
			}
		}
		for (const tool of state.tools.values()) {
			this.updateTool(tool);
		}
	}

	/** Draws the prompt as it arrives live; a snapshot entry renders it instead once it is persisted. */
	private updateLiveUser(tail: AgentMessage | undefined, state: RenderState): void {
		if (tail === undefined || tail.role !== "user" || this.liveUserStamp === tail.timestamp) {
			return;
		}
		if (this.isPersisted(tail, state)) {
			return;
		}
		this.liveUserStamp = tail.timestamp;
		const text = typeof tail.content === "string" ? tail.content : textOf(tail.content);
		this.container.addChild(new UserMessageComponent(text, undefined, undefined, undefined, String(tail.timestamp)));
	}

	/** Whether the streaming message already has a persisted entry, which renders it instead. */
	private isPersisted(message: AgentMessage, state: RenderState): boolean {
		return state.session.entries.some(
			(entry) =>
				entry.type === "message" &&
				entry.message.role === message.role &&
				entry.message.timestamp === message.timestamp,
		);
	}

	private updateStreaming(message: AssistantMessage): void {
		if (this.streaming === undefined) {
			const component = new AssistantMessageComponent(message);
			this.streaming = { id: String(message.timestamp), component };
			this.container.addChild(component);
			return;
		}
		this.streaming.component.updateContent(message, true);
	}

	/** Removes the live component once the entry it will persist as is rendered instead. */
	private dropStreaming(): void {
		if (this.streaming === undefined) {
			return;
		}
		this.container.removeChild(this.streaming.component);
		this.streaming = undefined;
	}

	private updateTool(tool: RenderTool): void {
		const text = `${tool.done ? theme.fg("success", "✓") : theme.fg("muted", "…")} ${theme.fg("toolTitle", tool.toolName)} ${tool.text.split("\n")[0] ?? ""}`;
		const existing = this.toolComponents.get(tool.toolCallId);
		if (existing !== undefined) {
			existing.setText(text);
			return;
		}
		const component = new Text(text);
		this.toolComponents.set(tool.toolCallId, component);
		this.container.addChild(component);
	}
}

// Response payloads are `unknown` on the wire; this reader is the client's trust boundary for the command list.
function readSessionCommands(data: unknown): Array<{ name: string; description?: string }> {
	if (typeof data !== "object" || data === null || !("commands" in data) || !Array.isArray(data.commands)) {
		return [];
	}
	const commands: Array<{ name: string; description?: string }> = [];
	for (const entry of data.commands) {
		if (typeof entry !== "object" || entry === null || !("name" in entry) || typeof entry.name !== "string") {
			continue;
		}
		commands.push({
			name: entry.name,
			...("description" in entry && typeof entry.description === "string" ? { description: entry.description } : {}),
		});
	}
	return commands;
}

/** The component for one persisted message, or nothing when the entry has no visible body. */
function messageComponent(message: AgentMessage, id: string): Component | undefined {
	if (message.role === "user") {
		const text = typeof message.content === "string" ? message.content : textOf(message.content);
		return new UserMessageComponent(text, undefined, undefined, undefined, id);
	}
	if (message.role === "assistant") {
		return new AssistantMessageComponent(message, false, undefined, "Thinking...", 1, [], id);
	}
	if (message.role === "toolResult") {
		const text = textOf(message.content);
		return new Text(theme.fg("muted", text.split("\n").slice(0, 3).join("\n")));
	}
	return undefined;
}

/** The plain text of a content block list. */
function textOf(content: readonly { type: string; text?: string }[]): string {
	return content
		.filter((block) => block.type === "text" && typeof block.text === "string")
		.map((block) => block.text)
		.join("\n");
}
