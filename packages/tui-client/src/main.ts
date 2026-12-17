/**
 * The attached client's terminal: it renders the folded state, sends what the user types, and exits with the
 * code that says why the attachment ended.
 */
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ImageContent } from "@earendil-works/pi-ai";
import type {
	CommandFor,
	CommandResultOf,
	CommandType,
	ServerRecord,
	SettingChange,
	SlashCommand,
	StartupState,
	WireDoubleEscapeAction,
	WireMermaidRenderingMode,
	WireQuietStartup,
	WireSettings,
	WorkingIndicatorOptions,
} from "@earendil-works/pi-protocol";
import type { AutocompleteItem, ScrollViewScrollbar, Terminal, TUI, WheelScrollLines } from "@earendil-works/pi-tui";
import {
	CombinedAutocompleteProvider,
	Container,
	fuzzyFilter,
	isViewportTUI,
	ProcessTerminal,
	Spacer,
	setKeybindings,
	Text,
} from "@earendil-works/pi-tui";
import { AuthFlow } from "./auth-flow.ts";
import { BlobReader } from "./blobs.ts";
import { reportBug } from "./bug-report-flow.ts";
import { type ChatViewport, createChatViewport } from "./chat-viewport.ts";
import { AttachClient, type ClientIdentity, type RequestOptions } from "./client.ts";
import { copyToClipboard, readClipboardFilePaths, readClipboardText } from "./clipboard.ts";
import { readClipboardImage } from "./clipboard-image.ts";
import { CLIENT_SLASH_COMMANDS, type CommandHost, executeCommand, parseCommandInput } from "./commands/index.ts";
import { ExtensionWidgetContainer } from "./components/extension-widget-container.ts";
import { FooterComponent, parseFooterState } from "./components/footer.ts";
import { keyText } from "./components/keybinding-hints.ts";
import { StartupHeader } from "./components/startup-header.ts";
import {
	BranchSummaryStatusIndicator,
	CompactionStatusIndicator,
	RetryStatusIndicator,
	type StatusIndicator,
	WorkingStatusIndicator,
} from "./components/status-indicator.ts";
import { crashLogPath, findExtensionStackMatches, formatCrashExtensionHint, recordCrash } from "./crash-log.ts";
import {
	crashExtensionSources,
	formatCrashReportInstructions,
	formatResumeCommand,
	isDeadTerminalError,
} from "./crash-notice.ts";
import { ClientEditor } from "./editor.ts";
import {
	closeExtensionUIDialogs,
	confirmDialog,
	type ExtensionUISlots,
	handleExtensionUIRequest,
} from "./extension-ui.ts";
import { editInExternalEditor } from "./external-editor.ts";
import { loadInputHistory, saveInputHistory } from "./history.ts";
import type { AppKeybinding } from "./keybindings.ts";
import { KeybindingsManager } from "./keybindings-manager.ts";
import { createMermaidMarkdownTransformer } from "./mermaid.ts";
import {
	extractImageMarkers,
	imageMarkerIds,
	parseImageFilePaths,
	preparePromptImage,
	readImageFile,
	toImageContent,
} from "./prompt-images.ts";
import { createInteractiveTui } from "./renderer.ts";
import {
	openModelSelector,
	openScopedModelsSelector,
	openThemeSelector,
	openThinkingSelector,
	type SelectorContext,
} from "./selectors.ts";
import { openForkSelector, openSessionSelector } from "./session-selectors.ts";
import { openSettingsSelector } from "./settings-selectors.ts";
import type { RenderIndicator } from "./state.ts";
import { initTheme, onThemeChange, setCustomThemesDir, theme } from "./theme/theme.ts";
import { InteractiveThemeController } from "./theme/theme-controller.ts";
import { TranscriptView } from "./transcript.ts";
import { openTreeSelector } from "./tree-selectors.ts";
import { openTrustSelector } from "./trust-selectors.ts";

/** Everything a launcher tells the client before it dials. */
export interface RunAttachedClientOptions {
	socketPath: string;
	cwd: string;
	/** The renderer to draw with; the launcher resolves it from `--tui-mode` and the settings. */
	tuiMode: "regular" | "fullscreen";
	/** Where the renderer writes its debug logs. */
	logDirectory: string;
	/** Where `keybindings.json` lives; absent keeps the defaults. */
	agentDir?: string;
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
const EXIT_TERMINAL_LOST = 129;
const TERMINAL_LOST_EXIT_TIMEOUT_MS = 5000;
const APP_NAME = "pi";

/**
 * Runs one attachment until the user detaches or the server ends it. Returns the process exit code: 0 for a
 * clean end, 2 when another client holds the session, 3 for a protocol mismatch, 1 for anything else.
 */
export async function runAttachedClient(options: RunAttachedClientOptions): Promise<number> {
	initTheme(undefined, false);
	if (options.agentDir !== undefined) setCustomThemesDir(join(options.agentDir, "themes"));
	const agentDir = options.agentDir ?? process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
	const crashPath = crashLogPath(agentDir);
	const terminal = options.terminal ?? new ProcessTerminal();
	const client = new AttachClient({
		socketPath: options.socketPath,
		client: options.client ?? { name: "pi attach", version: "0" },
	});
	let exitCode = EXIT_OK;
	let finish: (() => void) | undefined;
	const ended = new Promise<void>((resolve) => {
		finish = resolve;
	});
	let tuiStarted = false;
	let terminalStopped = false;
	let finalized = false;
	let localDetach = false;
	let detachRequested = false;
	let isShuttingDown = false;
	let terminalLost = false;
	let crashHandled = false;
	let resumeHintPrinted = false;
	let fullscreenExitOutput: WireSettings["fullscreenExitOutput"] = "transcript";
	let cachedStartupState: StartupState | undefined;
	const signalCleanupHandlers: Array<() => void> = [];

	const tui = createInteractiveTui({
		tuiMode: options.tuiMode,
		showHardwareCursor: options.showHardwareCursor ?? false,
		logDirectory: options.logDirectory,
		terminal,
		onRightClickPaste: () => {
			void pasteFromClipboard();
		},
		fullscreenCopyOnSelect: options.fullscreenCopyOnSelect,
		fullscreenWheelScrollLines: options.fullscreenWheelScrollLines,
	});
	tui.setSuspendSignalHandler(suspendClient);
	const transcript = new Container();
	const extensionStatus = new Container();
	const widgetsAbove = new ExtensionWidgetContainer();
	const widgetsAboveWithSpacer = new Container();
	widgetsAboveWithSpacer.addChild(new Spacer(1));
	widgetsAboveWithSpacer.addChild(widgetsAbove);
	const widgetsBelow = new ExtensionWidgetContainer();
	const footer = new FooterComponent();
	const startup = new StartupHeader();
	let serverVersion = "";
	const liveArea = new Container();
	const queueRows = new Container();
	liveArea.addChild(queueRows);
	const pendingImagesRow = new Text("", 1, 0);
	liveArea.addChild(pendingImagesRow);
	let nextImageId = 1;
	let imageWidthCells = 80;
	const pendingImages = new Map<number, { image: ImageContent; label: string }>();
	const sessionCommands = new Set<string>();
	const keybindings =
		options.agentDir === undefined ? new KeybindingsManager() : KeybindingsManager.create(options.agentDir);
	setKeybindings(keybindings);
	const addNote = (text: string): void => {
		transcript.addChild(new Text(theme.fg("muted", text)));
		tui.requestRender();
	};
	let doubleEscapeAction: WireDoubleEscapeAction = "tree";
	const historyPath = options.agentDir === undefined ? undefined : join(options.agentDir, "input-history.json");
	const actions: Partial<Record<AppKeybinding, () => void>> = {
		"app.thinking.cycle": () => void cycleThinking(),
		"app.model.cycleForward": () => void cycleModel("forward"),
		"app.model.cycleBackward": () => void cycleModel("backward"),
		"app.model.select": () => void runClientCommand("/model"),
		"app.tools.expand": () => {
			startup.setExpanded(view.toggleToolsExpanded());
			tui.requestRender();
		},
		"app.thinking.toggle": () => {
			view.toggleThinking();
			tui.requestRender();
		},
		"app.message.dequeue": () => void dequeue(),
		"app.message.copy": () => {
			if (tui.mode === "fullscreen" && tui.hasActiveSelection()) {
				void tui.copyActiveSelectionToClipboard().then((copied) => {
					if (copied) addNote("Copied selection to clipboard.");
					tui.requestRender();
				});
				return;
			}
			void runClientCommand("/copy");
		},
		"app.session.new": () => void runClientCommand("/new"),
		"app.session.fork": () => void runClientCommand("/fork"),
		"app.session.resume": () => void runClientCommand("/resume"),
		"app.session.tree": () => void runClientCommand("/tree"),
		"app.editor.external": () => void openExternalEditor(),
		"app.suspend": () => suspendClient(),
	};
	const editor = new ClientEditor(
		tui,
		keybindings,
		{
			onPrompt: (text) => {
				void handleSubmission(text);
			},
			onFollowUp: (text) => {
				const { message, images } = takePromptImages(text);
				client.send({
					type: "follow_up",
					message: message || (images.length > 0 ? "See attached images." : ""),
					...(images.length > 0 ? { images } : {}),
				});
				syncPendingImages();
			},
			onPasteImage: () => {
				void pasteFromClipboard();
			},
			onPasteText: (text) => {
				const paths = parseImageFilePaths(text);
				if (paths === null) return false;
				void attachImageFiles(paths);
				return true;
			},
			onDetach: () => {
				detachClient();
			},
			getDoubleEscapeAction: () => doubleEscapeAction,
			onDoubleEscape: (action) => {
				void runClientCommand(action === "tree" ? "/tree" : "/fork");
			},
			onRestoreQueues: (restoreOptions) => {
				void restoreQueues(restoreOptions).catch((error: unknown) => {
					addNote(`Error: ${error instanceof Error ? error.message : String(error)}`);
				});
			},
			isStreaming: () => client.current?.session.isStreaming === true,
			actions,
			onHistoryChange: (history) => {
				if (historyPath !== undefined) saveInputHistory(historyPath, history);
			},
		},
		{ embedWorkingStatus: true },
	);
	if (historyPath !== undefined) {
		const savedHistory = loadInputHistory(historyPath);
		for (let index = savedHistory.length - 1; index >= 0; index--) editor.addToHistory(savedHistory[index]);
	}
	let latestIndicator: RenderIndicator | undefined;
	let shownIndicator: RenderIndicator | undefined;
	let indicatorComponent: StatusIndicator | undefined;
	let workingMessage: string | undefined;
	let workingVisible = true;
	let workingIndicatorOptions: WorkingIndicatorOptions | undefined;
	const updateIndicator = (): void => {
		const next = latestIndicator?.kind === "working" && !workingVisible ? undefined : latestIndicator;
		if (sameIndicator(shownIndicator, next)) return;
		indicatorComponent?.dispose();
		shownIndicator = next;
		indicatorComponent =
			next === undefined
				? undefined
				: editorStatusIndicator(tui, editor, next, workingMessage, workingIndicatorOptions);
		editor.setWorkingStatusIndicator(indicatorComponent);
	};
	const syncIndicator = (next: RenderIndicator | undefined): void => {
		latestIndicator = next;
		updateIndicator();
	};
	const updateBorderColor = (level: ThinkingLevel): void => {
		editor.borderColor = editor.getText().trimStart().startsWith("!")
			? theme.getBashModeBorderColor()
			: theme.getThinkingBorderColor(level || "off");
		indicatorComponent?.invalidate();
		tui.requestRender();
	};
	editor.onChange = () => {
		updateBorderColor(client.current?.session.thinkingLevel ?? "off");
		syncPendingImages();
	};
	updateBorderColor("off");
	let settingsTheme: string | undefined;
	const themeController = new InteractiveThemeController(tui, {
		getSettingsManager: () => ({ getThemeSetting: () => settingsTheme }),
		showError: (message) => addNote(message),
		onChanged: () => {
			tui.invalidate();
			updateBorderColor(client.current?.session.thinkingLevel ?? "off");
			tui.requestRender();
		},
	});
	onThemeChange(() => {
		tui.invalidate();
		updateBorderColor(client.current?.session.thinkingLevel ?? "off");
		tui.requestRender();
	});
	const addRegularRoot = (root: Container): void => {
		root.addChild(startup.container);
		root.addChild(widgetsAbove);
		root.addChild(transcript);
		root.addChild(new Spacer(1));
		root.addChild(liveArea);
		root.addChild(editor);
		root.addChild(widgetsBelow);
		root.addChild(extensionStatus);
		root.addChild(footer);
	};
	let chatViewport: ChatViewport | undefined;
	if (isViewportTUI(tui)) {
		// The fullscreen renderer shows a scrollable transcript above a docked input area instead of the main-screen
		// scrollback, so the same containers are laid out by a viewport that owns the layout.
		const document = new Container();
		document.addChild(startup.container);
		document.addChild(transcript);
		chatViewport = createChatViewport({
			document,
			pendingMessages: liveArea,
			status: extensionStatus,
			editor,
			footer,
			widgetsAbove: widgetsAboveWithSpacer,
			widgetsBelow,
			scrollbar: options.fullscreenScrollbar ?? "auto",
			scrollbarTrackStyle: (text) => theme.fg("scrollbarTrack", text),
			scrollbarThumbStyle: (text) => theme.fg("scrollbarThumb", text),
		});
		tui.setLayoutRoot(chatViewport.root);
	} else {
		const root = new Container();
		addRegularRoot(root);
		tui.addChild(root);
	}
	tui.setFocus(editor);

	const call: CommandHost["call"] = async <K extends CommandType>(
		command: CommandFor<K>,
		requestOptions?: RequestOptions,
	) => {
		const response = await client.request(command, requestOptions);
		scheduleFooterRefresh();
		if (!response.success) {
			throw new Error(response.error ?? `${command.type} failed`);
		}
		// The server fills response data by the protocol's command result map; the record envelope
		// types it unknown, so this is where the wire shape is asserted once for all commands.
		return response.data as CommandResultOf<K>;
	};
	const auth = new AuthFlow({
		tui,
		call,
		respond: (loginId, promptId, response) => client.sendAuthResponse(loginId, promptId, response),
		cancel: (loginId) => client.sendAuthCancel(loginId),
		note: addNote,
	});
	const selectorContext: SelectorContext = {
		call,
		note: addNote,
		previewTheme: (themeSettingOrName) => themeController.preview(themeSettingOrName),
		applyTheme: (themeSetting) => themeController.setThemeSetting(themeSetting),
		restoreTheme: () => themeController.applyCurrentSetting(),
	};
	let applyLocalSetting: (change: SettingChange) => void = () => {};
	const host: CommandHost = {
		selectSettings: () =>
			openSettingsSelector(tui, {
				...selectorContext,
				applyLocalSetting: (change) => applyLocalSetting(change),
			}),
		selectTrust: () => openTrustSelector(tui, selectorContext),
		call,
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
		confirm: (title, message) => confirmDialog(tui, title, message),
		selectModel: (initialSearch) => openModelSelector(tui, selectorContext, initialSearch),
		selectThinkingLevel: () => openThinkingSelector(tui, selectorContext),
		selectScopedModels: () => openScopedModelsSelector(tui, selectorContext),
		selectTheme: () => openThemeSelector(tui, selectorContext),
		selectSession: () => openSessionSelector(tui, selectorContext),
		selectFork: () => openForkSelector(tui, { call, setEditorText: (text) => editor.setText(text) }),
		selectTree: (initialSelectedId) =>
			openTreeSelector(
				tui,
				{
					...selectorContext,
					copyText: host.copyText,
					getEditorText: () => editor.getExpandedText(),
					setEditorText: (text) => {
						editor.setText(text);
						tui.requestRender();
					},
					setBranchSummaryIndicator: (active) => syncIndicator(active ? { kind: "branch_summary" } : undefined),
					setEscapeHandler: (handler) => {
						const previous = editor.onEscape;
						editor.onEscape = handler ?? (() => {});
						return previous;
					},
				},
				initialSelectedId,
			),
		login: (providerRef) => auth.login(providerRef),
		logout: () => auth.logout(),
		bugReport: (hint) =>
			reportBug(
				{
					tui,
					call,
					status: addNote,
					error: (message) => addNote(`Error: ${message}`),
				},
				hint,
			),
		afterReload: async () => {
			keybindings.reload();
			try {
				const settings = await host.call({ type: "get_settings" });
				applyInitialSettings(settings);
				settingsTheme = settings.currentTheme;
				themeController.setThemeSetting(settings.currentTheme);
				await themeController.waitForTerminalColors();
			} catch {
				// Keep the current settings and theme when the session cannot list them.
			}
			await primeCompletion();
			tui.requestRender();
		},
		detach: () => {
			detachClient();
		},
	};
	const slots: ExtensionUISlots = {
		setStatus: (key: string, text: string | undefined) => {
			footer.setExtensionStatus(key, text);
			tui.requestRender();
		},
		setWidget: (key: string, lines: string[] | undefined, placement: "aboveEditor" | "belowEditor") => {
			widgetsAbove.remove(key);
			widgetsBelow.remove(key);
			const target = placement === "aboveEditor" ? widgetsAbove : widgetsBelow;
			if (lines !== undefined) {
				target.set(key, lines);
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
		setWorkingMessage: (message: string | undefined) => {
			workingMessage = message;
			if (latestIndicator?.kind === "working" && indicatorComponent !== undefined) {
				indicatorComponent.setMessage(message ?? "Working");
				tui.requestRender();
			}
		},
		setWorkingVisible: (visible: boolean) => {
			workingVisible = visible;
			updateIndicator();
			tui.requestRender();
		},
		setWorkingIndicator: (options: WorkingIndicatorOptions | undefined) => {
			workingIndicatorOptions = options;
			if (latestIndicator?.kind === "working" && indicatorComponent !== undefined) {
				indicatorComponent.setIndicator(options);
				tui.requestRender();
			}
		},
		setHiddenThinkingLabel: (label: string | undefined) => {
			view.setHiddenThinkingLabel(label);
		},
		setBlocked: (status) => {
			if (status === undefined) {
				tui.terminal.setProgramStatus({ state: "idle", app: "pi" });
			} else {
				tui.terminal.setProgramStatus({
					state: "blocked",
					app: "pi",
					kind: status.kind,
					message: status.message,
				});
			}
		},
	};
	/** Removes markers still present in the editor and updates the pending image chips line. */
	function syncPendingImages(): void {
		const activeIds = imageMarkerIds(editor.getText());
		for (const id of [...pendingImages.keys()]) {
			if (!activeIds.has(id)) pendingImages.delete(id);
		}
		const chips = [...pendingImages.entries()]
			.filter(([id]) => activeIds.has(id))
			.map(([id, entry]) => `[Image #${id}] ${entry.label}`);
		pendingImagesRow.setText(chips.length > 0 ? theme.fg("muted", `Images: ${chips.join("  ")}`) : "");
	}

	/** Consumes the referenced pending images for a prompt and strips their markers from its text. */
	function takePromptImages(text: string): { message: string; images: ImageContent[] } {
		const { message, ids } = extractImageMarkers(text);
		const images: ImageContent[] = [];
		for (const id of ids) {
			const entry = pendingImages.get(id);
			if (entry !== undefined) images.push(entry.image);
		}
		if (ids.length > 0) {
			for (const id of ids) pendingImages.delete(id);
			editor.setText(editor.getText().replace(/\[Image #\d+\]/g, ""));
			syncPendingImages();
		}
		return { message, images };
	}

	/** Inserts an image marker at the cursor and records the processed image as pending. */
	function addPendingImage(prepared: Awaited<ReturnType<typeof preparePromptImage>>, label: string): void {
		const id = nextImageId++;
		pendingImages.set(id, { image: toImageContent(prepared), label });
		const marker = `[Image #${id}]`;
		const cursor = editor.getCursor();
		const currentLine = editor.getText().split("\n")[cursor.line] ?? "";
		const before = cursor.col > 0 ? currentLine[cursor.col - 1] : "";
		const after = currentLine[cursor.col];
		const leading = before && !/\s/.test(before) ? " " : "";
		const trailing = after && !/\s/.test(after) ? " " : "";
		editor.insertTextAtCursor(`${leading}${marker}${trailing}`);
		syncPendingImages();
		tui.requestRender();
	}

	async function attachImage(bytes: Uint8Array, mimeType: string, label: string): Promise<void> {
		try {
			const prepared = await preparePromptImage(bytes, mimeType, imageWidthCells);
			addPendingImage(prepared, label);
		} catch (error) {
			addNote(`Could not attach image: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	async function attachImageFiles(paths: readonly string[]): Promise<void> {
		for (const path of paths) {
			const file = readImageFile(path);
			if (file === null) continue;
			await attachImage(file.bytes, file.mimeType, basename(path));
		}
	}

	/** Sends a submission through the command layer; only prompts reach the session as prompts. */
	async function handleSubmission(text: string): Promise<void> {
		editor.addToHistory(text);
		const { message: promptText, images } = takePromptImages(text);
		const outcome = await executeCommand(parseCommandInput(promptText), host);
		if (outcome.kind === "prompt") {
			client.send({
				type: "prompt",
				message: outcome.text || (images.length > 0 ? "See attached images." : ""),
				...(images.length > 0 ? { images } : {}),
			});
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

	/** Ctrl+V: clipboard files become image attachments where possible, otherwise paths; images attach directly. */
	async function pasteFromClipboard(): Promise<void> {
		try {
			const filePaths = await readClipboardFilePaths();
			if (filePaths !== null && filePaths.length > 0) {
				if (filePaths.some((filePath) => /\p{Cc}/u.test(filePath))) {
					throw new Error("Clipboard file path contains control characters");
				}
				const bashMode = editor.getText().trimStart().startsWith("!");
				if (!bashMode && filePaths.every((filePath) => readImageFile(filePath) !== null)) {
					await attachImageFiles(filePaths);
					return;
				}
				const paths = bashMode ? filePaths.map(quoteIfNeeded).join(" ") : filePaths.join("\n");
				const cursor = editor.getCursor();
				const currentLine = editor.getText().split("\n")[cursor.line] ?? "";
				const characterBefore = cursor.col > 0 ? currentLine[cursor.col - 1] : "";
				const characterAfter = currentLine[cursor.col];
				const leading = characterBefore && !/\s/.test(characterBefore) ? " " : "";
				const trailing = characterAfter && !/\s/.test(characterAfter) ? " " : "";
				editor.insertTextAtCursor(`${leading}${paths}${trailing}`);
				tui.requestRender();
				return;
			}
			const image = await readClipboardImage();
			if (image !== null) {
				await attachImage(image.bytes, image.mimeType, "clipboard");
				return;
			}
			const text = await readClipboardText();
			if (text !== null && text.length > 0) {
				editor.insertTextAtCursor(text);
				tui.requestRender();
			}
		} catch (error) {
			addNote(`Error: Failed to paste from clipboard: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Draws an extension failure in the transcript the way `showExtensionError` does. */
	function addExtensionError(record: Extract<ServerRecord, { type: "extension_error" }>): void {
		transcript.addChild(new Text(theme.fg("error", `Extension "${record.extensionPath}" error: ${record.error}`)));
		if (record.stack !== undefined) {
			const stackLines = record.stack.split("\n").slice(1);
			if (stackLines.length > 0) {
				transcript.addChild(new Text(theme.fg("dim", stackLines.map((line) => `  ${line.trim()}`).join("\n"))));
			}
		}
		tui.requestRender();
	}

	/** Runs a built-in command from a keybinding the way typing it would. */
	async function runClientCommand(text: string): Promise<void> {
		const outcome = await executeCommand(parseCommandInput(text), host);
		if (outcome.kind === "prompt") {
			addNote(`/${text.replace(/^\//, "")} is not supported by an attached client.`);
			return;
		}
		if (outcome.kind === "detach") {
			host.detach();
			return;
		}
		if (outcome.text !== undefined) addNote(outcome.text);
	}

	/** Shift+Tab: advances the session's thinking level and reports it, as the interactive mode does. */
	async function cycleThinking(): Promise<void> {
		try {
			const result = await host.call({ type: "cycle_thinking_level" });
			addNote(result === null ? "Current model does not support thinking" : `Thinking level: ${result.level}`);
		} catch (error) {
			addNote(`Error: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Ctrl+P / Ctrl+Shift+Alt+P: advances or rewinds the session's model and reports the choice. */
	async function cycleModel(direction: "forward" | "backward"): Promise<void> {
		try {
			const result = await host.call({ type: "cycle_model", direction });
			if (result === null) {
				addNote("Only one model available");
				return;
			}
			const label = result.model.name.length > 0 ? result.model.name : result.model.id;
			const thinking = result.thinkingLevel !== "off" ? ` (thinking: ${result.thinkingLevel})` : "";
			addNote(`Switched to ${label}${thinking}`);
		} catch (error) {
			addNote(`Error: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Empties the server's queue into the editor; while streaming, Escape also aborts the turn. */
	async function restoreQueues(restoreOptions: { abort?: boolean } = {}): Promise<number> {
		const queued = await host.call({ type: "clear_queue" });
		const all = [...queued.steering, ...queued.followUp];
		if (all.length > 0) {
			const currentText = editor.getExpandedText();
			const combined = [all.join("\n\n"), currentText].filter((text) => text.trim().length > 0).join("\n\n");
			editor.setText(combined);
			tui.requestRender();
		}
		if (restoreOptions.abort === true) client.send({ type: "abort" });
		return all.length;
	}

	/** Alt+Up: moves queued messages back into the editor and says how many. */
	async function dequeue(): Promise<void> {
		try {
			const restored = await restoreQueues();
			addNote(
				restored === 0
					? "No queued messages to restore"
					: `Restored ${restored} queued message${restored > 1 ? "s" : ""} to editor`,
			);
		} catch (error) {
			addNote(`Error: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Ctrl+G: opens the prompt in $VISUAL/$EDITOR (nano on Unix, notepad on Windows) and resumes the TUI. */
	async function openExternalEditor(): Promise<void> {
		const command = process.env.VISUAL || process.env.EDITOR || (process.platform === "win32" ? "notepad" : "nano");
		const content = editor.getExpandedText();
		tui.stop();
		try {
			const result = await editInExternalEditor({ command, content });
			if (result.status === "complete") {
				editor.setText(result.content);
			} else {
				addNote(result.message);
			}
		} finally {
			tui.start();
			tui.requestRender(true);
		}
	}

	/** Ctrl+Z: suspends the client process; resuming repaints the terminal. */
	function suspendClient(): void {
		if (process.platform === "win32") {
			addNote("Suspend to background is not supported on Windows.");
			return;
		}
		const keepAlive = setInterval(() => {}, 2 ** 30);
		const ignoreSigint = (): void => {};
		process.on("SIGINT", ignoreSigint);
		process.once("SIGCONT", () => {
			clearInterval(keepAlive);
			process.removeListener("SIGINT", ignoreSigint);
			tui.start();
			tui.requestRender(true);
		});
		try {
			tui.stop();
			process.kill(0, "SIGTSTP");
		} catch (error) {
			clearInterval(keepAlive);
			process.removeListener("SIGINT", ignoreSigint);
			tui.start();
			tui.requestRender(true);
			addNote(`Failed to suspend: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Clears the parts of the layout that belong to the session the client switched away from. */
	function resetSessionUI(): void {
		auth.close();
		closeExtensionUIDialogs(tui);
		extensionStatus.clear();
		footer.clearExtensionStatuses();
		widgetsAbove.clearWidgets();
		widgetsBelow.clearWidgets();
		workingMessage = undefined;
		workingVisible = true;
		workingIndicatorOptions = undefined;
		view.setHiddenThinkingLabel(undefined);
	}

	/** Reads the session's own commands and gives the editor completion for them and the built-ins. */
	async function primeCompletion(): Promise<void> {
		let commands: SlashCommand[] = [];
		try {
			commands = (await host.call({ type: "get_commands" })).commands;
		} catch {
			// A session that cannot list commands still completes the client's built-ins.
		}
		sessionCommands.clear();
		for (const command of commands) {
			sessionCommands.add(command.name);
		}
		const completeArgument = async (commandName: string, prefix: string): Promise<AutocompleteItem[] | null> => {
			try {
				switch (commandName) {
					case "model": {
						const { models } = await host.call({ type: "get_available_models" });
						const candidates = models.map((model) => ({
							search: `${model.provider}/${model.id} ${model.name ?? ""} ${model.provider}`,
							item: {
								value: `${model.provider}/${model.id}`,
								label: model.name || model.id,
								description: model.provider,
							},
						}));
						return fuzzyFilter(candidates, prefix, (candidate) => candidate.search).map(
							(candidate) => candidate.item,
						);
					}
					case "thinking": {
						const { levels } = await host.call({ type: "get_available_thinking_levels" });
						return fuzzyFilter([...levels], prefix, (level) => level).map((level) => ({
							value: level,
							label: level,
						}));
					}
					case "login": {
						const { providers } = await host.call({ type: "get_login_providers" });
						const candidates = providers
							.filter((provider) => provider.hasLogin)
							.map((provider) => ({
								search: `${provider.id} ${provider.name} ${provider.methodName ?? ""}`,
								item: {
									value: provider.id,
									label: provider.name,
									...(provider.methodName ? { description: provider.methodName } : {}),
								},
							}));
						return fuzzyFilter(candidates, prefix, (candidate) => candidate.search).map(
							(candidate) => candidate.item,
						);
					}
					default: {
						const result = await host.call({
							type: "get_argument_completions",
							command: commandName,
							argumentPrefix: prefix,
						});
						return result.items;
					}
				}
			} catch {
				return null;
			}
		};
		const builtins = CLIENT_SLASH_COMMANDS.filter((command) => command.supported).map((command) => ({
			name: command.name,
			description: command.description,
			...(command.argumentHint === undefined ? {} : { argumentHint: command.argumentHint }),
			...(command.name === "model" || command.name === "thinking" || command.name === "login"
				? { getArgumentCompletions: (prefix: string) => completeArgument(command.name, prefix) }
				: {}),
		}));
		const sessionAutocompleteCommands = commands.map((command) => ({
			...command,
			getArgumentCompletions: (prefix: string) => completeArgument(command.name, prefix),
		}));
		const provider = new CombinedAutocompleteProvider(
			[...builtins, ...sessionAutocompleteCommands],
			client.current?.session.session.cwd ?? options.cwd,
			options.fdPath ?? null,
		);
		editor.setAutocompleteProvider(provider);
	}

	/** Reads the session's startup details and refreshes the header without disturbing the transcript. */
	async function refreshStartup(): Promise<void> {
		try {
			const state = await host.call({ type: "get_startup" });
			const crash = state.crash ?? cachedStartupState?.crash;
			cachedStartupState = crash === undefined ? state : { ...state, crash };
			startup.render(cachedStartupState, {
				version: serverVersion,
				quietStartup: currentQuietStartup,
				cwd: client.current?.session.session.cwd ?? options.cwd,
			});
		} catch {
			// Keep the previous startup details when the session cannot report them.
		}
		tui.requestRender();
	}

	/** Coalesces footer reads: deltas and tool updates arrive many times per second and ask once. */
	let footerTimer: ReturnType<typeof setTimeout> | undefined;
	function scheduleFooterRefresh(): void {
		if (footerTimer !== undefined) {
			return;
		}
		const timer = setTimeout(() => {
			footerTimer = undefined;
			void client
				.request({ type: "get_footer" })
				.then((response) => {
					if (!response.success) {
						return;
					}
					footer.setState(parseFooterState(response.data));
					tui.requestRender();
				})
				.catch(() => {});
		}, 50);
		timer.unref?.();
		footerTimer = timer;
	}

	let currentQuietStartup: WireQuietStartup = false;
	let appTitle = "pi";
	let lastTitle: string | undefined;
	const updateTitle = (session: { cwd: string; name?: string }): void => {
		const title = session.name
			? `${appTitle} - ${session.name} - ${basename(session.cwd)}`
			: `${appTitle} - ${basename(session.cwd)}`;
		if (title === lastTitle) return;
		lastTitle = title;
		tui.terminal.setTitle(title);
	};
	let historyEpoch = -1;
	let completionPrimed = false;
	let startupPrimed = false;
	const blobs = new BlobReader();
	let mermaidRenderingMode: WireMermaidRenderingMode = "streaming";
	const view = new TranscriptView({
		container: transcript,
		ui: tui,
		cwd: options.cwd,
		blobs,
		markdownTransformers: [createMermaidMarkdownTransformer({ getMode: () => mermaidRenderingMode, theme })],
	});
	const applyInitialSettings = (settings: WireSettings): void => {
		view.setHideThinkingBlock(settings.hideThinkingBlock);
		view.setOutputPad(settings.outputPad);
		view.setShowImages(settings.showImages);
		view.setImageWidthCells(settings.imageWidthCells);
		imageWidthCells = settings.imageWidthCells;
		editor.setPaddingX(settings.editorPaddingX);
		editor.setAutocompleteMaxVisible(settings.autocompleteMaxVisible);
		currentQuietStartup = settings.quietStartup;
		mermaidRenderingMode = settings.mermaidRenderingMode;
		doubleEscapeAction = settings.doubleEscapeAction;
		fullscreenExitOutput = settings.fullscreenExitOutput;
		tui.setShowHardwareCursor(settings.showHardwareCursor);
		tui.setClearOnShrink(settings.clearOnShrink);
		chatViewport?.transcript.setScrollbar(settings.fullscreenScrollbar);
		if (tui.mode === "fullscreen") {
			tui.setCopyOnSelect(settings.fullscreenCopyOnSelect);
			tui.setWheelScrollLines(settings.fullscreenWheelScrollLines);
		}
	};
	applyLocalSetting = (change: SettingChange): void => {
		switch (change.key) {
			case "theme":
				themeController.setThemeSetting(change.value);
				break;
			case "hide_thinking_block":
				view.setHideThinkingBlock(change.value);
				break;
			case "output_pad":
				view.setOutputPad(change.value);
				break;
			case "show_images":
				view.setShowImages(change.value);
				break;
			case "image_width_cells":
				view.setImageWidthCells(change.value);
				imageWidthCells = change.value;
				break;
			case "quiet_startup":
				currentQuietStartup = change.value;
				void refreshStartup();
				break;
			case "editor_padding_x":
				editor.setPaddingX(change.value);
				break;
			case "autocomplete_max_visible":
				editor.setAutocompleteMaxVisible(change.value);
				break;
			case "show_hardware_cursor":
				tui.setShowHardwareCursor(change.value);
				break;
			case "clear_on_shrink":
				tui.setClearOnShrink(change.value);
				break;
			case "fullscreen_scrollbar":
				chatViewport?.transcript.setScrollbar(change.value);
				break;
			case "fullscreen_copy_on_select":
				if (tui.mode === "fullscreen") tui.setCopyOnSelect(change.value);
				break;
			case "fullscreen_wheel_scroll_lines":
				if (tui.mode === "fullscreen") tui.setWheelScrollLines(change.value);
				break;
			case "fullscreen_exit_output":
				fullscreenExitOutput = change.value;
				break;
			case "mermaid_rendering_mode":
				mermaidRenderingMode = change.value;
				tui.invalidate();
				break;
			case "double_escape_action":
				doubleEscapeAction = change.value;
				break;
			case "tui_mode":
				if (change.value !== tui.mode) {
					addNote("TUI mode change takes effect the next time the client starts.");
				}
				break;
		}
		tui.requestRender();
	};
	client.onState((next) => {
		if (next.snapshotEpoch !== historyEpoch) {
			historyEpoch = next.snapshotEpoch;
			resetSessionUI();
			for (const message of next.messages) {
				if (message.role !== "user") continue;
				const text = userHistoryText(message.content);
				if (text.length > 0) editor.addToHistory(text);
			}
			if (completionPrimed) void primeCompletion();
			if (startupPrimed) void refreshStartup();
		}
		view.update(next);
		updateTitle(next.session.session);
		syncIndicator(next.indicator);
		updateBorderColor(next.session.thinkingLevel);
		queueRows.clear();
		for (const message of next.queue.steering) {
			queueRows.addChild(new Text(theme.fg("dim", `Steering: ${preview(message)}`)));
		}
		for (const message of next.queue.followUp) {
			queueRows.addChild(new Text(theme.fg("dim", `Follow-up: ${preview(message)}`)));
		}
		if (next.queue.steering.length + next.queue.followUp.length > 0) {
			queueRows.addChild(
				new Text(theme.fg("dim", `↳ ${keyText("app.message.dequeue")} to edit all queued messages`)),
			);
		}
		scheduleFooterRefresh();
		tui.requestRender();
	});
	client.onRecord((record) => {
		auth.handleRecord(record);
		if (record.type === "welcome") {
			blobs.setDirectory(record.blobsDir);
			serverVersion = record.server.version;
			appTitle = record.appTitle ?? record.server.name;
			updateTitle(record.session);
			return;
		}
		if (record.type === "extension_error") {
			addExtensionError(record);
			return;
		}
		if (record.type !== "extension_ui_request") {
			return;
		}
		void handleExtensionUIRequest(tui, record.request, slots).then((response) => {
			if (response !== undefined) {
				client.sendExtensionUIResponse(record.id, response);
			}
		});
	});
	/** Marks an operator-initiated detach, closes the socket, and lets quit paths print the resume hint. */
	function detachClient(): void {
		if (detachRequested) return;
		detachRequested = true;
		localDetach = true;
		client.close();
		finish?.();
	}

	/** Ends the attachment exactly once: restores the terminal, removes process handlers, and prints exit output. */
	function finalizeExit(): void {
		if (finalized) return;
		finalized = true;
		unregisterProcessHandlers();
		try {
			disposeClientResources();
		} catch {}
		stopClientTui();
		printResumeHint();
	}

	/** The resume command printed after a normal detach so the user can find the session again. */
	function printResumeHint(): void {
		if (resumeHintPrinted || !localDetach || crashHandled || terminalLost || !process.stdout.isTTY) return;
		resumeHintPrinted = true;
		const session = client.current?.session.session;
		if (!session) return;
		const resume = formatResumeCommand(session);
		if (resume === undefined) return;
		process.stdout.write(`${theme.fg("dim", "To resume this session:")}\n${resume}\n`);
	}

	/** Stops the active renderer, dumping the folded transcript when fullscreen exit output asks for it. */
	function stopClientTui(): void {
		if (terminalStopped) return;
		terminalStopped = true;
		if (!tuiStarted) return;
		try {
			while (tui.hasOverlay()) tui.hideOverlay();
		} catch {}
		if (tui.mode === "fullscreen" && fullscreenExitOutput === "transcript") {
			try {
				tui.stop({ preserveScreen: true });
				const exitTui = createInteractiveTui({
					tuiMode: "regular",
					showHardwareCursor: tui.getShowHardwareCursor(),
					logDirectory: options.logDirectory,
					terminal,
				});
				exitTui.setClearOnShrink(tui.getClearOnShrink());
				const root = new Container();
				addRegularRoot(root);
				exitTui.addChild(root);
				exitTui.renderNow();
				exitTui.stop();
			} catch {
				// The terminal is already failing; exiting still has to finish.
			}
			return;
		}
		try {
			tui.stop({ preserveScreen: tui.mode === "fullscreen" });
		} catch {}
	}

	/** Releases resources shared by every exit path without touching the terminal. */
	function disposeClientResources(): void {
		try {
			auth.close();
		} catch {}
		try {
			themeController.dispose();
		} catch {}
		try {
			indicatorComponent?.dispose();
		} catch {}
		indicatorComponent = undefined;
	}

	function crashVersion(): string {
		return serverVersion.length > 0 ? serverVersion : (options.client?.version ?? "0");
	}

	function recordClientCrash(kind: "uncaught_exception" | "terminal_lost", error: unknown) {
		const session = client.current?.session.session;
		return recordCrash(
			{
				kind,
				error,
				sessionFile: session?.file,
				cwd: session?.cwd ?? options.cwd,
				version: crashVersion(),
			},
			crashPath,
		);
	}

	function getCrashExtensionHint(error: Error): string | undefined {
		try {
			if (cachedStartupState === undefined) return undefined;
			return formatCrashExtensionHint(
				findExtensionStackMatches(error.stack, crashExtensionSources(cachedStartupState.extensions)),
				APP_NAME,
			);
		} catch {
			return undefined;
		}
	}

	/** Last-resort handler that restores the terminal and records an uncaught exception before exiting 1. */
	function uncaughtCrash(error: Error): void {
		if (crashHandled) return;
		crashHandled = true;
		if (isShuttingDown) {
			exitCode = EXIT_FAILED;
			finish?.();
			return;
		}
		isShuttingDown = true;
		try {
			unregisterProcessHandlers();
		} catch {}
		try {
			disposeClientResources();
		} catch {}
		stopClientTui();
		process.stderr.write(`${APP_NAME} exiting due to uncaughtException:\n`);
		process.stderr.write(`${error.stack ?? error.message}\n`);
		const extensionHint = getCrashExtensionHint(error);
		if (extensionHint !== undefined) process.stderr.write(`\n${extensionHint}\n`);
		const recorded = recordClientCrash("uncaught_exception", error);
		if (recorded !== undefined) {
			process.stderr.write(`\n${formatCrashReportInstructions(recorded.sessionFile ?? undefined, APP_NAME)}\n`);
		}
		exitCode = EXIT_FAILED;
		try {
			client.close();
		} catch {}
		finalizeExit();
		finish?.();
	}

	/** Records a lost terminal and exits 129 without drawing on the dead terminal. */
	function handleTerminalLost(error: Error): void {
		if (terminalLost) return;
		terminalLost = true;
		const timer = setTimeout(() => {
			exitCode = EXIT_TERMINAL_LOST;
			finish?.();
		}, TERMINAL_LOST_EXIT_TIMEOUT_MS);
		timer.unref?.();
		if (isShuttingDown) return;
		isShuttingDown = true;
		recordClientCrash("terminal_lost", error);
		try {
			disposeClientResources();
		} catch {}
		terminalStopped = true;
		exitCode = EXIT_TERMINAL_LOST;
		try {
			client.close();
		} catch {}
		finalizeExit();
		finish?.();
	}

	/** Installs signal, terminal stream, and uncaught-exception handlers for the attachment's lifetime. */
	function registerProcessHandlers(): void {
		const signals: NodeJS.Signals[] = ["SIGTERM", "SIGHUP"];
		if (process.platform === "win32") signals.push("SIGBREAK");
		for (const signal of signals) {
			const handler = (): void => {
				if (isShuttingDown) return;
				isShuttingDown = true;
				client.close();
				finish?.();
			};
			process.prependListener(signal, handler);
			signalCleanupHandlers.push(() => process.off(signal, handler));
		}
		const terminalErrorHandler = (error: Error): void => {
			if (!isDeadTerminalError(error)) throw error;
			handleTerminalLost(error);
		};
		for (const stream of [process.stdin, process.stdout, process.stderr]) {
			stream.on("error", terminalErrorHandler);
			signalCleanupHandlers.push(() => stream.off("error", terminalErrorHandler));
		}
		const uncaughtExceptionHandler = (error: Error): void => {
			uncaughtCrash(error);
		};
		process.prependListener("uncaughtException", uncaughtExceptionHandler);
		signalCleanupHandlers.push(() => process.off("uncaughtException", uncaughtExceptionHandler));
	}

	/** Removes every process listener installed by registerProcessHandlers and the abort listener. */
	function unregisterProcessHandlers(): void {
		for (const cleanup of signalCleanupHandlers) cleanup();
		signalCleanupHandlers.length = 0;
	}

	let closed = false;
	client.onClose((close) => {
		closed = true;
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
		finalizeExit();
		finish?.();
	});
	const onAbort = (): void => {
		detachClient();
	};
	options.signal?.addEventListener("abort", onAbort);
	signalCleanupHandlers.push(() => options.signal?.removeEventListener("abort", onAbort));
	registerProcessHandlers();

	try {
		await client.connect();
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		process.stderr.write(`${message}\n`);
		finalizeExit();
		return message.includes("refused the attach") ? EXIT_BUSY : EXIT_FAILED;
	}
	if (closed) {
		finalizeExit();
		return exitCode;
	}
	tui.start();
	tuiStarted = true;
	try {
		const settings = await host.call({ type: "get_settings" });
		applyInitialSettings(settings);
		settingsTheme = settings.currentTheme;
		themeController.setThemeSetting(settings.currentTheme);
		await themeController.waitForTerminalColors();
	} catch {
		// Keep the default theme and client defaults when the session does not report settings.
		themeController.applyFromSettings();
		await themeController.waitForTerminalColors();
	}
	if (closed) {
		finalizeExit();
		return exitCode;
	}
	void refreshStartup();
	startupPrimed = true;
	await primeCompletion();
	completionPrimed = true;
	scheduleFooterRefresh();
	await ended;
	finalizeExit();
	return exitCode;
}

/** Whether two indicators describe the same activity; identity alone would rebuild a countdown on every delta. */
function sameIndicator(a: RenderIndicator | undefined, b: RenderIndicator | undefined): boolean {
	if (a === undefined || b === undefined) {
		return a === b;
	}
	if (a.kind !== b.kind) {
		return false;
	}
	switch (a.kind) {
		case "working":
		case "branch_summary":
			return true;
		case "retry":
			return (
				b.kind === "retry" && a.attempt === b.attempt && a.maxAttempts === b.maxAttempts && a.delayMs === b.delayMs
			);
		case "compaction":
			return b.kind === "compaction" && a.reason === b.reason;
	}
}

/** Builds the spinner row for one indicator, coloured like the editor border when the interactive mode embeds it. */
function editorStatusIndicator(
	tui: TUI,
	editor: ClientEditor,
	indicator: RenderIndicator,
	workingMessage: string | undefined,
	workingIndicatorOptions: WorkingIndicatorOptions | undefined,
): StatusIndicator {
	const borderColor = (text: string) => editor.borderColor(text);
	switch (indicator.kind) {
		case "working":
			return new WorkingStatusIndicator(tui, workingMessage ?? "Working", workingIndicatorOptions, borderColor);
		case "retry":
			return new RetryStatusIndicator(tui, indicator.attempt, indicator.maxAttempts, indicator.delayMs);
		case "compaction":
			return new CompactionStatusIndicator(tui, indicator.reason, borderColor);
		case "branch_summary":
			return new BranchSummaryStatusIndicator(tui);
	}
}

/** Shell-quotes a pasted path for `!` bash mode, as the interactive mode does. */
function quoteIfNeeded(value: string): string {
	if (value.length > 0 && !/[^a-zA-Z0-9_\-./~:@]/.test(value)) {
		return value;
	}
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** The text a stored user message contributes to Up/Down history, as the interactive mode seeds it. */
function userHistoryText(content: Extract<AgentMessage, { role: "user" }>["content"]): string {
	if (typeof content === "string") return content;
	return content
		.filter((block): block is { type: "text"; text: string } => block.type === "text")
		.map((block) => block.text)
		.join("")
		.trim();
}

/** First line of a queued message, shortened so the row above the editor stays one line. */
function preview(message: string): string {
	const line = message.split("\n", 1)[0] ?? "";
	return line.length > 80 ? `${line.slice(0, 77)}...` : line;
}
