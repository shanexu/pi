/**
 * One placement of extension widgets: string widgets are keyed, padded by one column, and capped at
 * ten lines with a truncation notice, the same rules interactive mode applies.
 */
import { Container, Text } from "@earendil-works/pi-tui";
import { theme } from "../theme/theme.ts";
import { ThemedText } from "./themed-text.ts";

/** Widgets longer than this show the first ten lines and a truncation notice. */
export const MAX_EXTENSION_WIDGET_LINES = 10;

/** Keyed extension widgets for one placement, updated by key without restarting the renderer. */
export class ExtensionWidgetContainer extends Container {
	private readonly widgets = new Map<string, Container>();

	/** Replaces one key at the end of the placement, or removes it when lines is undefined. */
	set(key: string, lines: string[] | undefined): void {
		this.remove(key);
		if (lines === undefined) {
			return;
		}
		const widget = new Container();
		for (const line of lines.slice(0, MAX_EXTENSION_WIDGET_LINES)) {
			widget.addChild(new Text(line, 1, 0));
		}
		if (lines.length > MAX_EXTENSION_WIDGET_LINES) {
			widget.addChild(new ThemedText(() => theme.fg("muted", "... (widget truncated)"), 1, 0));
		}
		this.widgets.set(key, widget);
		this.addChild(widget);
	}

	/** Removes one key's widget. */
	remove(key: string): void {
		const existing = this.widgets.get(key);
		if (existing === undefined) {
			return;
		}
		this.removeChild(existing);
		this.widgets.delete(key);
	}

	/** Removes every widget, e.g. when the attached session switches. */
	clearWidgets(): void {
		this.clear();
		this.widgets.clear();
	}
}
