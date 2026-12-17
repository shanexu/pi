/**
 * Extension dialogs over the protocol.
 *
 * The server runs no terminal, so a dialog is a request record the client answers; a dialog with no
 * client attached, or one whose answer never comes, is cancelled rather than left hanging.
 */
import { randomUUID } from "node:crypto";
import type { ExtensionUIRequest, ExtensionUIResponse } from "@earendil-works/pi-protocol";
import type {
	ExtensionUIContext,
	ExtensionUIDialogOptions,
	ExtensionWidgetOptions,
	WorkingIndicatorOptions,
} from "../../core/extensions/index.ts";
import { type Theme, theme } from "../interactive/theme/theme.ts";

/** How long a dialog waits for an answer when neither the extension nor the caller sets a timeout. */
const DEFAULT_REQUEST_TIMEOUT_MS = 5 * 60 * 1000;

export interface ServerExtensionUIOptions {
	/** Emits one request; the server wraps it in a record and gives it a sequence number. */
	send: (id: string, request: ExtensionUIRequest) => void;
	/** Whether a client is attached; a dialog with nobody to answer is cancelled at once. */
	hasClient: () => boolean;
	requestTimeoutMs?: number;
}

export interface ServerExtensionUI {
	uiContext: ExtensionUIContext;
	/** Answers a pending dialog; an unknown or already answered id is ignored. */
	resolve(id: string, response: ExtensionUIResponse): void;
}

export function createServerExtensionUI(options: ServerExtensionUIOptions): ServerExtensionUI {
	const pending = new Map<string, (response: ExtensionUIResponse) => void>();
	const timeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

	function dialog<T>(
		request: ExtensionUIRequest,
		cancelledValue: T,
		read: (response: ExtensionUIResponse) => T,
		dialogOptions?: ExtensionUIDialogOptions,
	): Promise<T> {
		if (dialogOptions?.signal?.aborted || !options.hasClient()) return Promise.resolve(cancelledValue);

		const id = randomUUID();
		return new Promise<T>((resolve) => {
			let timer: ReturnType<typeof setTimeout> | undefined;
			const settle = (value: T) => {
				if (timer) clearTimeout(timer);
				dialogOptions?.signal?.removeEventListener("abort", onAbort);
				pending.delete(id);
				resolve(value);
			};
			const onAbort = () => settle(cancelledValue);
			dialogOptions?.signal?.addEventListener("abort", onAbort, { once: true });
			timer = setTimeout(() => settle(cancelledValue), dialogOptions?.timeout ?? timeoutMs);
			pending.set(id, (response) => settle(read(response)));
			options.send(id, request);
		});
	}

	const readValue = (response: ExtensionUIResponse) => ("value" in response ? response.value : undefined);
	const readConfirmed = (response: ExtensionUIResponse) => ("confirmed" in response ? response.confirmed : false);

	const uiContext: ExtensionUIContext = {
		select: (title, items, dialogOptions) =>
			dialog(
				{
					method: "select",
					title,
					options: items,
					timeout: dialogOptions?.timeout,
					blockedKind: dialogOptions?.blockedKind,
				},
				undefined,
				readValue,
				dialogOptions,
			),

		confirm: (title, message, dialogOptions) =>
			dialog(
				{
					method: "confirm",
					title,
					message,
					timeout: dialogOptions?.timeout,
					blockedKind: dialogOptions?.blockedKind,
				},
				false,
				readConfirmed,
				dialogOptions,
			),

		input: (title, placeholder, dialogOptions) =>
			dialog(
				{
					method: "input",
					title,
					placeholder,
					timeout: dialogOptions?.timeout,
					blockedKind: dialogOptions?.blockedKind,
				},
				undefined,
				readValue,
				dialogOptions,
			),

		editor: (title, prefill) => dialog({ method: "editor", title, prefill }, undefined, readValue),

		notify(message: string, type?: "info" | "warning" | "error"): void {
			// Nobody answers a notification, so its id exists only to keep records well formed.
			options.send(randomUUID(), { method: "notify", message, notifyType: type });
		},

		onTerminalInput(): () => void {
			// Raw terminal input belongs to a client with a terminal; the server has neither.
			return () => {};
		},

		setStatus(key: string, text: string | undefined): void {
			options.send(randomUUID(), { method: "setStatus", statusKey: key, statusText: text });
		},

		setWorkingMessage(message?: string): void {
			options.send(randomUUID(), { method: "setWorkingMessage", message });
		},

		setWorkingVisible(visible: boolean): void {
			options.send(randomUUID(), { method: "setWorkingVisible", visible });
		},

		setWorkingIndicator(indicatorOptions?: WorkingIndicatorOptions): void {
			options.send(randomUUID(), { method: "setWorkingIndicator", options: indicatorOptions });
		},

		setHiddenThinkingLabel(label?: string): void {
			options.send(randomUUID(), { method: "setHiddenThinkingLabel", label });
		},

		setWidget(key: string, content: unknown, options_?: ExtensionWidgetOptions): void {
			// A component factory needs a terminal; only the string form of a widget can cross the wire.
			if (content === undefined || Array.isArray(content)) {
				options.send(randomUUID(), {
					method: "setWidget",
					widgetKey: key,
					widgetLines: content as string[] | undefined,
					widgetPlacement: options_?.placement,
				});
			}
		},

		setFooter(_factory: unknown): void {
			// A footer is a component; components do not cross the wire.
		},

		setHeader(_factory: unknown): void {
			// A header is a component; components do not cross the wire.
		},

		setTitle(title: string): void {
			options.send(randomUUID(), { method: "setTitle", title });
		},

		custom<T>(): Promise<T> {
			// Component factories need a terminal the server does not own, so custom() is a documented no-op
			// like RPC mode. Extensions use dialogs or guard their component UI with ctx.mode === "tui".
			return Promise.resolve(undefined as T);
		},

		pasteToEditor(text: string): void {
			this.setEditorText(text);
		},

		setEditorText(text: string): void {
			options.send(randomUUID(), { method: "set_editor_text", text });
		},

		getEditorText(): string {
			// The client owns the editor; the server cannot read it synchronously.
			return "";
		},

		addAutocompleteProvider(): void {
			// Autocomplete is the client's.
		},

		setEditorComponent(): void {
			// The editor is the client's.
		},

		getEditorComponent() {
			return undefined;
		},

		get theme(): Theme {
			return theme;
		},

		getAllThemes() {
			return [];
		},

		getTheme(_name: string) {
			return undefined;
		},

		setTheme(_theme: string | Theme) {
			return { success: false, error: "Theme switching is not supported in server mode" };
		},

		getToolsExpanded() {
			return false;
		},

		setToolsExpanded(_expanded: boolean) {
			// Tool expansion belongs to the client's view.
		},
	};

	return {
		uiContext,
		resolve: (id, response) => pending.get(id)?.(response),
	};
}
