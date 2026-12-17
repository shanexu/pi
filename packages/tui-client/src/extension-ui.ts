/**
 * The terminal side of the extension UI bridge: a dialog request becomes a stacked overlay the user answers,
 * and a slot request updates a piece of the layout instead.
 */
import type {
	ExtensionUIBlockedKind,
	ExtensionUIRequest,
	ExtensionUIResponse,
	WorkingIndicatorOptions,
} from "@earendil-works/pi-protocol";
import { type Component, getKeybindings, type OverlayHandle, type TUI } from "@earendil-works/pi-tui";
import { ExtensionEditorComponent } from "./components/extension-editor.ts";
import { ExtensionInputComponent } from "./components/extension-input.ts";
import { ExtensionSelectorComponent } from "./components/extension-selector.ts";

/** What a dialog is blocked on, reported to the terminal's program status. */
export interface ExtensionUIBlockedStatus {
	kind: ExtensionUIBlockedKind;
	message: string;
}

/** Where the client keeps the parts of the layout that extensions can change. */
export interface ExtensionUISlots {
	setStatus: (key: string, text: string | undefined) => void;
	setWidget: (key: string, lines: string[] | undefined, placement: "aboveEditor" | "belowEditor") => void;
	setTitle: (title: string) => void;
	notify: (message: string, type: "info" | "warning" | "error" | undefined) => void;
	setEditorText: (text: string) => void;
	setWorkingMessage: (message: string | undefined) => void;
	setWorkingVisible: (visible: boolean) => void;
	setWorkingIndicator: (options: WorkingIndicatorOptions | undefined) => void;
	setHiddenThinkingLabel: (label: string | undefined) => void;
	setBlocked: (status: ExtensionUIBlockedStatus | undefined) => void;
}

/** Asks a yes/no question using the legacy extension confirm selector. */
export function confirmDialog(tui: TUI, title: string, message: string): Promise<boolean> {
	return openDialog(tui, undefined, blockedStatus("permission", title), (finish) =>
		confirmComponent(tui, title, message, undefined, finish),
	).then((response) => "confirmed" in response && response.confirmed);
}

/** Shows a single-choice dialog and resolves with the chosen option, or undefined when cancelled. */
export function selectDialog(
	tui: TUI,
	title: string,
	options: string[],
	description?: string,
): Promise<string | undefined> {
	return openDialog(tui, undefined, blockedStatus("question", title), (finish) =>
		selectComponent(tui, title, options, undefined, finish, description),
	).then((response) => ("value" in response ? response.value : undefined));
}

/** Shows a multi-line editor dialog and resolves with the entered text, or undefined when cancelled. */
export function editorDialog(
	tui: TUI,
	title: string,
	prefill?: string,
	description?: string,
): Promise<string | undefined> {
	return openDialog(tui, undefined, blockedStatus("question", title), (finish) =>
		editorComponent(tui, title, prefill, finish, description),
	).then((response) => ("value" in response ? response.value : undefined));
}

const DIALOG_OVERLAY = { anchor: "center", width: "100%", maxHeight: "100%" } as const;

interface DialogEntry {
	component: Component & { dispose?: () => void };
	handle: OverlayHandle;
	blocked: ExtensionUIBlockedStatus;
	discard: () => void;
}

interface DialogStack {
	entries: DialogEntry[];
	report?: (status: ExtensionUIBlockedStatus | undefined) => void;
}

/** Dialogs open on each TUI, stacked so a new dialog hides the visible one and closing it restores the previous. */
const dialogStacks = new WeakMap<TUI, DialogStack>();

/**
 * Answers one request. A dialog resolves with the user's answer or `cancelled`; a slot request updates the
 * layout and resolves with nothing, because the server does not wait for an answer to those.
 */
export function handleExtensionUIRequest(
	tui: TUI,
	request: ExtensionUIRequest,
	slots: ExtensionUISlots,
): Promise<ExtensionUIResponse | undefined> {
	switch (request.method) {
		case "select":
			return openDialog(tui, slots, blockedStatus(request.blockedKind ?? "question", request.title), (finish) =>
				selectComponent(tui, request.title, request.options, request.timeout, finish),
			);
		case "confirm":
			return openDialog(tui, slots, blockedStatus(request.blockedKind ?? "permission", request.title), (finish) =>
				confirmComponent(tui, request.title, request.message, request.timeout, finish),
			);
		case "input":
			return openDialog(tui, slots, blockedStatus(request.blockedKind ?? "question", request.title), (finish) =>
				inputComponent(tui, request.title, request.placeholder, request.timeout, finish),
			);
		case "editor":
			return openDialog(tui, slots, blockedStatus("question", request.title), (finish) =>
				editorComponent(tui, request.title, request.prefill, finish),
			);
		case "notify":
			slots.notify(request.message, request.notifyType);
			return Promise.resolve(undefined);
		case "setStatus":
			slots.setStatus(request.statusKey, request.statusText);
			return Promise.resolve(undefined);
		case "setWidget":
			slots.setWidget(request.widgetKey, request.widgetLines, request.widgetPlacement ?? "aboveEditor");
			return Promise.resolve(undefined);
		case "setTitle":
			slots.setTitle(request.title);
			return Promise.resolve(undefined);
		case "set_editor_text":
			slots.setEditorText(request.text);
			return Promise.resolve(undefined);
		case "setWorkingMessage":
			slots.setWorkingMessage(request.message);
			return Promise.resolve(undefined);
		case "setWorkingVisible":
			slots.setWorkingVisible(request.visible);
			return Promise.resolve(undefined);
		case "setWorkingIndicator":
			slots.setWorkingIndicator(request.options);
			return Promise.resolve(undefined);
		case "setHiddenThinkingLabel":
			slots.setHiddenThinkingLabel(request.label);
			return Promise.resolve(undefined);
	}
}

/** Dismisses dialogs left open by the previous session; the server no longer waits for their answers. */
export function closeExtensionUIDialogs(tui: TUI): void {
	const stack = dialogStacks.get(tui);
	if (stack === undefined) return;
	dialogStacks.delete(tui);
	for (const entry of stack.entries) entry.discard();
	stack.report?.(undefined);
	tui.requestRender();
}

/** Builds the legacy selector for a select or confirm request and shows it on the dialog stack. */
function selectComponent(
	tui: TUI,
	title: string,
	options: string[],
	timeout: number | undefined,
	finish: (response: ExtensionUIResponse) => void,
	description?: string,
): Component & { dispose?: () => void } {
	return new ExtensionSelectorComponent(
		title,
		options,
		(option) => finish({ value: option }),
		() => finish({ cancelled: true }),
		{ tui, timeout, ...(description === undefined ? {} : { description }) },
	);
}

/** Builds the legacy selector for a confirm, titled with the message on its second line. */
function confirmComponent(
	tui: TUI,
	title: string,
	message: string,
	timeout: number | undefined,
	finish: (response: ExtensionUIResponse) => void,
): Component & { dispose?: () => void } {
	return new ExtensionSelectorComponent(
		`${title}\n${message}`,
		["Yes", "No"],
		(option) => finish({ confirmed: option === "Yes" }),
		() => finish({ cancelled: true }),
		{ tui, timeout },
	);
}

/** Builds the legacy text input component. */
function inputComponent(
	tui: TUI,
	title: string,
	placeholder: string | undefined,
	timeout: number | undefined,
	finish: (response: ExtensionUIResponse) => void,
): Component & { dispose?: () => void } {
	return new ExtensionInputComponent(
		title,
		placeholder,
		(value) => finish({ value }),
		() => finish({ cancelled: true }),
		{ tui, timeout },
	);
}

/** Builds the legacy multi-line editor component. */
function editorComponent(
	tui: TUI,
	title: string,
	prefill: string | undefined,
	finish: (response: ExtensionUIResponse) => void,
	description?: string,
): Component & { dispose?: () => void } {
	return new ExtensionEditorComponent(
		tui,
		getKeybindings(),
		title,
		prefill,
		(value) => finish({ value }),
		() => finish({ cancelled: true }),
		description === undefined ? undefined : { description },
	);
}

/** Shows a dialog as a stacked overlay and settles once with the user's answer. */
function openDialog(
	tui: TUI,
	slots: ExtensionUISlots | undefined,
	blocked: ExtensionUIBlockedStatus,
	build: (finish: (response: ExtensionUIResponse) => void) => Component & { dispose?: () => void },
): Promise<ExtensionUIResponse> {
	return new Promise((resolve) => {
		let finished = false;
		let entry: DialogEntry;
		const finish = (response: ExtensionUIResponse): void => {
			if (finished) return;
			finished = true;
			leave(tui, entry);
			entry.handle.hide();
			entry.component.dispose?.();
			resolve(response);
		};
		const component = build(finish);
		entry = pushDialog(tui, component, blocked, slots, () => {
			finished = true;
		});
	});
}

/** Puts a dialog on top of the stack, hides the previous one, and reports its blocked status. */
function pushDialog(
	tui: TUI,
	component: Component & { dispose?: () => void },
	blocked: ExtensionUIBlockedStatus,
	slots: ExtensionUISlots | undefined,
	markFinished: () => void,
): DialogEntry {
	let stack = dialogStacks.get(tui);
	if (stack === undefined) {
		stack = { entries: [] };
		dialogStacks.set(tui, stack);
	}
	if (slots !== undefined) stack.report = slots.setBlocked;
	stack.entries.at(-1)?.handle.setHidden(true);

	const handle = tui.showOverlay(component, DIALOG_OVERLAY);
	const entry: DialogEntry = {
		component,
		handle,
		blocked,
		discard: () => {
			markFinished();
			handle.hide();
			component.dispose?.();
		},
	};
	stack.entries.push(entry);
	stack.report?.(blocked);
	tui.requestRender();
	return entry;
}

/** Removes a finished dialog and restores the dialog underneath it, if any. */
function leave(tui: TUI, entry: DialogEntry): void {
	const stack = dialogStacks.get(tui);
	if (stack === undefined) return;
	const index = stack.entries.indexOf(entry);
	if (index === -1) return;
	stack.entries.splice(index, 1);
	if (stack.entries.length === 0) {
		dialogStacks.delete(tui);
		stack.report?.(undefined);
	} else if (index === stack.entries.length) {
		const top = stack.entries.at(-1);
		if (top !== undefined) {
			top.handle.setHidden(false);
			top.handle.focus();
		}
		stack.report?.(top?.blocked);
	}
	tui.requestRender();
}

/** Blocked status for a dialog; its message is the first line of the title. */
function blockedStatus(kind: ExtensionUIBlockedKind, title: string): ExtensionUIBlockedStatus {
	return { kind, message: title.split(/\r?\n/, 1)[0] ?? title };
}
