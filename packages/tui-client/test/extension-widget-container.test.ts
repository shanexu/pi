/**
 * One placement of extension widgets: keyed replacement, one-column padding, and the ten-line cap.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { ExtensionWidgetContainer, MAX_EXTENSION_WIDGET_LINES } from "../src/components/extension-widget-container.ts";
import { initTheme } from "../src/theme/theme.ts";

describe("ExtensionWidgetContainer", () => {
	beforeEach(() => initTheme(undefined, false));

	it("renders one-column padded lines and removes a key", () => {
		const widgets = new ExtensionWidgetContainer();
		widgets.set("build", ["first", "second"]);
		const lines = widgets.render(40);
		expect(lines).toHaveLength(2);
		expect(lines[0]).toContain(" first");
		expect(lines[1]).toContain(" second");

		widgets.set("build", undefined);
		expect(widgets.render(40)).toEqual([]);
		widgets.set("other", ["third"]);
		widgets.set("other", undefined);
		expect(widgets.render(40)).toEqual([]);
	});

	it("caps a widget at ten lines and adds a truncation notice", () => {
		const widgets = new ExtensionWidgetContainer();
		const content = Array.from({ length: MAX_EXTENSION_WIDGET_LINES + 2 }, (_, index) => `line ${index + 1}`);
		widgets.set("long", content);
		const lines = widgets.render(40);
		expect(lines).toHaveLength(MAX_EXTENSION_WIDGET_LINES + 1);
		expect(lines[0]).toContain("line 1");
		expect(lines[MAX_EXTENSION_WIDGET_LINES - 1]).toContain("line 10");
		expect(lines[MAX_EXTENSION_WIDGET_LINES]).toContain("... (widget truncated)");
		expect(lines.join("\n")).not.toContain("line 11");
	});

	it("replaces a key at the end of its placement and clears every widget", () => {
		const widgets = new ExtensionWidgetContainer();
		widgets.set("a", ["old-a"]);
		widgets.set("b", ["b"]);
		widgets.set("a", ["new-a"]);
		const rendered = widgets.render(40).join("\n");
		expect(rendered.indexOf("b")).toBeLessThan(rendered.indexOf("new-a"));
		expect(rendered).not.toContain("old-a");

		widgets.clearWidgets();
		expect(widgets.render(40)).toEqual([]);
	});
});
