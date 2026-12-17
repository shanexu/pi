/**
 * The first-time setup dialog shows the analytics opt-in and reports the chosen answer.
 */
import { setKeybindings } from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
	FIRST_TIME_SETUP_QUESTION,
	FirstTimeSetupComponent,
	type FirstTimeSetupResult,
} from "../src/components/first-time-setup.ts";
import { piLogoLines, piWordmark, supportsPiLogo } from "../src/components/pi-logo.ts";
import { KeybindingsManager } from "../src/keybindings-manager.ts";
import { initTheme } from "../src/theme/theme.ts";

describe("FirstTimeSetupComponent", () => {
	beforeAll(() => {
		initTheme("dark");
		setKeybindings(new KeybindingsManager());
	});

	it("renders the colored pi logo and analytics opt-in without a theme picker", () => {
		const component = new FirstTimeSetupComponent({
			onSubmit: vi.fn(),
			onCancel: vi.fn(),
		});

		const output = component.render(80).join("\n");
		const expectedLogoLines = supportsPiLogo() ? piLogoLines() : [piWordmark()];

		for (const line of expectedLogoLines) {
			expect(output).toContain(line);
		}
		expect(output).toContain(FIRST_TIME_SETUP_QUESTION);
		expect(output).not.toContain("Pick a theme.");
	});

	it("submits analytics opt-in on confirm", () => {
		const submitted: FirstTimeSetupResult[] = [];
		const component = new FirstTimeSetupComponent({
			onSubmit: (result) => submitted.push(result),
			onCancel: vi.fn(),
		});

		component.handleInput("\r");

		expect(submitted).toEqual([{ shareAnalytics: true }]);
	});

	it("submits analytics opt-out after moving down", () => {
		const submitted: FirstTimeSetupResult[] = [];
		const component = new FirstTimeSetupComponent({
			onSubmit: (result) => submitted.push(result),
			onCancel: vi.fn(),
		});

		component.handleInput("j");
		component.handleInput("\r");

		expect(submitted).toEqual([{ shareAnalytics: false }]);
	});

	it("cancels on escape", () => {
		const onCancel = vi.fn();
		const component = new FirstTimeSetupComponent({
			onSubmit: vi.fn(),
			onCancel,
		});

		component.handleInput("\x1b");

		expect(onCancel).toHaveBeenCalledOnce();
	});
});
