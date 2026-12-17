/**
 * The terminal side of the extension UI bridge: a dialog request becomes an overlay the user answers,
 * and a slot request updates a piece of the layout instead.
 */
import type { ExtensionUIRequest, ExtensionUIResponse, WorkingIndicatorOptions } from "@earendil-works/pi-protocol";
import {
	type Component,
	Container,
	Editor,
	getKeybindings,
	Input,
	type SelectItem,
	SelectList,
	type SelectListTheme,
	Spacer,
	Text,
	type TUI,
} from "@earendil-works/pi-tui";
import { getEditorTheme, theme } from "./theme/theme.ts";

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
}

/** Asks a yes/no question using the same overlay as extension confirms. */
export function confirmDialog(tui: TUI, title: string, message: string): Promise<boolean> {
	let answer = false;
	return dialog(tui, title, undefined, (finish) =>
		confirmBody(message, (response) => {
			answer = "confirmed" in response && response.confirmed;
			finish(response);
		}),
	).then(() => answer);
}

/** Shows a single-choice dialog and resolves with the chosen option, or undefined when cancelled. */
export function selectDialog(tui: TUI, title: string, options: string[]): Promise<string | undefined> {
	return dialog(tui, title, undefined, (finish) => selectBody(options, finish)).then((response) =>
		"value" in response ? response.value : undefined,
	);
}

/** Shows a multi-line editor dialog and resolves with the entered text, or undefined when cancelled. */
export function editorDialog(tui: TUI, title: string, prefill?: string): Promise<string | undefined> {
	return dialog(tui, title, undefined, (finish) => editorBody(tui, prefill, finish)).then((response) =>
		"value" in response ? response.value : undefined,
	);
}

const DIALOG_WIDTH = 64;
const DIALOG_MAX_HEIGHT = 18;

/** Dialogs currently open on a TUI, so a session switch can dismiss them. */
const dialogs = new WeakMap<TUI, Set<() => void>>();

/**
 * Answers one request. A dialog resolves with the user's answer or `cancelled`; a slot request updates the
 * layout and resolves with nothing, because the server does not wait for an answer to those.
 */
/** Dismisses dialogs left open by the previous session; the server no longer waits for their answers. */
export function closeExtensionUIDialogs(tui: TUI): void {
	for (const cancel of [...(dialogs.get(tui) ?? [])]) cancel();
}

export function handleExtensionUIRequest(
	tui: TUI,
	request: ExtensionUIRequest,
	slots: ExtensionUISlots,
): Promise<ExtensionUIResponse | undefined> {
	switch (request.method) {
		case "select":
			return dialog(tui, request.title, request.timeout, (finish) => selectBody(request.options, finish));
		case "confirm":
			return dialog(tui, request.title, request.timeout, (finish) => confirmBody(request.message, finish));
		case "input":
			return dialog(tui, request.title, request.timeout, (finish) => inputBody(request.placeholder, finish));
		case "editor":
			return dialog(tui, request.title, undefined, (finish) => editorBody(tui, request.prefill, finish));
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

/** Shows a centered overlay with a title and the body built for this dialog, and settles once. */
function dialog(
	tui: TUI,
	title: string,
	timeout: number | undefined,
	build: (finish: (response: ExtensionUIResponse) => void) => DialogContent,
): Promise<ExtensionUIResponse> {
	return new Promise((resolve) => {
		let finished = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let hide = (): void => {};

		const cancel = (): void => {
			if (finished) return;
			finished = true;
			if (timer !== undefined) clearTimeout(timer);
			hide();
			tui.requestRender();
			leave(tui, cancel);
		};

		const finish = (response: ExtensionUIResponse) => {
			if (finished) return;
			cancel();
			resolve(response);
		};

		const content = build(finish);
		const frame = new DialogFrame(
			title,
			content.body,
			content.input,
			new Text(theme.fg("muted", "enter to answer, esc to cancel")),
		);

		hide = tui.showOverlay(frame, { anchor: "center", width: DIALOG_WIDTH, maxHeight: DIALOG_MAX_HEIGHT }).hide;
		let open = dialogs.get(tui);
		if (open === undefined) {
			open = new Set();
			dialogs.set(tui, open);
		}
		open.add(cancel);
		if (timeout !== undefined) {
			timer = setTimeout(() => finish({ cancelled: true }), timeout);
		}
	});
}

function leave(tui: TUI, cancel: () => void): void {
	const open = dialogs.get(tui);
	if (open === undefined) return;
	open.delete(cancel);
	if (open.size === 0) dialogs.delete(tui);
}

/** The parts of a dialog: what it draws and what receives the keys the user presses. */
interface DialogContent {
	body: Component;
	input: Component;
}

/** Draws the title, the dialog body and a hint, and forwards keys to the one component that answers them. */
class DialogFrame extends Container {
	private readonly input: Component;

	constructor(title: string, body: Component, input: Component, hint: Component) {
		super();
		this.input = input;
		this.addChild(new Text(theme.bold(title)));
		this.addChild(new Spacer(1));
		this.addChild(body);
		this.addChild(new Spacer(1));
		this.addChild(hint);
	}

	handleInput(data: string): void {
		this.input.handleInput?.(data);
	}
}

/** A single-choice list; the answer is the value of the chosen item. */
function selectBody(options: string[], finish: (response: ExtensionUIResponse) => void): DialogContent {
	const list = new SelectList(
		options.map((option) => ({ value: option, label: option })),
		Math.min(options.length, 10),
		selectTheme(),
	);
	list.onSelect = (item: SelectItem) => finish({ value: item.value });
	list.onCancel = () => finish({ cancelled: true });
	return { body: list, input: list };
}

/** A yes/no list; enter answers the highlighted choice, which starts on yes. */
function confirmBody(message: string, finish: (response: ExtensionUIResponse) => void): DialogContent {
	const body = new Container();
	body.addChild(new Text(message));
	body.addChild(new Spacer(1));
	const list = new SelectList(
		[
			{ value: "yes", label: "Yes" },
			{ value: "no", label: "No" },
		],
		2,
		selectTheme(),
	);
	list.onSelect = (item: SelectItem) => finish({ confirmed: item.value === "yes" });
	list.onCancel = () => finish({ cancelled: true });
	body.addChild(list);
	return { body, input: list };
}

/** One line of text; enter answers with it, escape cancels. */
function inputBody(placeholder: string | undefined, finish: (response: ExtensionUIResponse) => void): DialogContent {
	const input = new Input({ placeholder: placeholder ?? "" });
	input.onSubmit = (value: string) => finish({ value });
	input.onEscape = () => finish({ cancelled: true });
	return { body: input, input };
}

/** The multi-line editor, prefilled when the extension asked for it. */
function editorBody(
	tui: TUI,
	prefill: string | undefined,
	finish: (response: ExtensionUIResponse) => void,
): DialogContent {
	const editor = new Editor(tui, getEditorTheme());
	if (prefill !== undefined) editor.setText(prefill);
	editor.onSubmit = (value: string) => finish({ value });
	return {
		body: editor,
		input: new CancelableInput(editor, () => finish({ cancelled: true })),
	};
}

/** Forwards keys to an editor widget and turns the cancel key into a cancelled response. */
class CancelableInput implements Component {
	private readonly input: Component;
	private readonly onCancel: () => void;

	constructor(input: Component, onCancel: () => void) {
		this.input = input;
		this.onCancel = onCancel;
	}

	invalidate(): void {
		this.input.invalidate?.();
	}

	render(width: number): string[] {
		return [...this.input.render(width)];
	}

	handleInput(data: string): void {
		if (getKeybindings().matches(data, "tui.select.cancel")) {
			this.onCancel();
			return;
		}
		this.input.handleInput?.(data);
	}
}

/** The list colors from the client theme. */
function selectTheme(): SelectListTheme {
	return {
		selectedPrefix: (text) => theme.fg("accent", text),
		selectedText: (text) => theme.bg("selectedBg", text),
		description: (text) => theme.fg("muted", text),
		scrollInfo: (text) => theme.fg("muted", text),
		noMatch: (text) => theme.fg("muted", text),
	};
}
