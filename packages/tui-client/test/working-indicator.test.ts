import type { TUI } from "@earendil-works/pi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { WorkingIndicatorComponent } from "../src/components/working-indicator.ts";
import { initTheme } from "../src/theme/theme.ts";

const tui = {
	requestRender: () => {},
} as unknown as TUI;

describe("WorkingIndicatorComponent", () => {
	beforeEach(() => initTheme(undefined, false));

	it("draws nothing while idle", () => {
		expect(new WorkingIndicatorComponent(tui).render(80)).toEqual([]);
	});

	it("draws a spinner row while streaming and clears it after", () => {
		const indicator = new WorkingIndicatorComponent(tui);
		indicator.setStreaming(true);
		const lines = indicator.render(80);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain("Working...");
		indicator.setStreaming(false);
		expect(indicator.render(80)).toEqual([]);
	});
});
