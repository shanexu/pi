/**
 * The renderer factory: fullscreen mode builds the alt screen, regular mode builds the main screen.
 */
import { TuiAltScreen, TuiMainScreen } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { createInteractiveTui } from "../src/renderer.ts";
import { initTheme } from "../src/theme/theme.ts";

describe("createInteractiveTui", () => {
	initTheme(undefined, false);

	it("builds the alt screen in fullscreen mode", () => {
		const tui = createInteractiveTui({
			tuiMode: "fullscreen",
			showHardwareCursor: false,
			logDirectory: "/tmp",
			terminal: new VirtualTerminal(80, 24),
		});
		expect(tui).toBeInstanceOf(TuiAltScreen);
	});

	it("builds the main screen in regular mode", () => {
		const tui = createInteractiveTui({
			tuiMode: "regular",
			showHardwareCursor: false,
			logDirectory: "/tmp",
			terminal: new VirtualTerminal(80, 24),
		});
		expect(tui).toBeInstanceOf(TuiMainScreen);
	});
});
