/**
 * The startup header renders the session's version, instructions, loaded resources, model scope and
 * startup diagnostics from the wire startup state.
 */
import type { StartupState } from "@earendil-works/pi-protocol";
import { setKeybindings } from "@earendil-works/pi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { StartupHeader } from "../src/components/startup-header.ts";
import { KeybindingsManager } from "../src/keybindings-manager.ts";
import { initTheme } from "../src/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function startup(overrides: Partial<StartupState> = {}): StartupState {
	return {
		modelScope: [],
		context: [],
		skills: [],
		prompts: [],
		extensions: [],
		diagnostics: [],
		...overrides,
	};
}

function render(header: StartupHeader): string {
	return stripAnsi(header.container.render(160).join("\n"));
}

describe("StartupHeader", () => {
	beforeEach(() => {
		initTheme("dark", false);
		setKeybindings(new KeybindingsManager());
	});

	it("shows the version and full instructions with details turned on", () => {
		const header = new StartupHeader();
		header.render(startup(), { version: "1.2.3", quietStartup: false, cwd: "/workspace" });

		expect(render(header)).toContain("v1.2.3");
		expect(render(header)).toContain("Press ");

		header.setExpanded(true);
		const text = render(header);
		expect(text).toContain("to cycle models");
		expect(text).toContain("to expand tools");
	});

	it("shows only the compact header for quietStartup header", () => {
		const header = new StartupHeader();
		header.render(startup({ skills: [{ name: "skill", path: "/workspace/skill.md" }] }), {
			version: "1.2.3",
			quietStartup: "header",
			cwd: "/workspace",
		});

		const text = render(header);
		expect(text).toContain("v1.2.3");
		expect(text).not.toContain("[Skills]");
	});

	it("lists loaded resources and expands them to paths", () => {
		const header = new StartupHeader();
		header.render(
			startup({
				skills: [{ name: "skill", path: "/workspace/skill.md" }],
				prompts: [{ name: "/review", path: "/workspace/review.md" }],
			}),
			{ version: "1.2.3", quietStartup: false, cwd: "/workspace" },
		);

		expect(render(header)).toContain("[Skills]");
		expect(render(header)).toContain("  skill");
		expect(render(header)).toContain("[Prompts]");
		expect(render(header)).toContain("  /review");

		header.setExpanded(true);
		expect(render(header)).toContain("skill.md");
		expect(render(header)).toContain("review.md");
	});

	it("shows startup diagnostics even when quiet startup hides the header", () => {
		const header = new StartupHeader();
		header.render(
			startup({
				diagnostics: [
					{ category: "skills", type: "warning", message: "missing skill", path: "/workspace/broken.md" },
					{ category: "runtime", type: "warning", message: "fallback model" },
				],
			}),
			{ version: "1.2.3", quietStartup: true, cwd: "/workspace" },
		);

		const text = render(header);
		expect(text).not.toContain("v1.2.3");
		expect(text).toContain("[Skill warnings]");
		expect(text).toContain("missing skill");
		expect(text).toContain("[Startup]");
		expect(text).toContain("fallback model");
	});

	it("shows the previous crash notice and extension hint even with quiet startup", () => {
		const header = new StartupHeader();
		header.render(
			startup({
				crash: {
					kind: "uncaught_exception",
					message: "boom",
					timestamp: "2026-01-01T00:00:00.000Z",
					extensionHint: "A stack frame came from loaded extension `bad-ext`.",
				},
			}),
			{ version: "1.2.3", quietStartup: true, cwd: "/workspace" },
		);

		const text = render(header);
		expect(text).toContain("pi crashed on");
		expect(text).toContain("Run /bug to report it; the crash details are attached automatically.");
		expect(text).toContain("loaded extension `bad-ext`");
	});

	it("shows scoped models with thinking levels and the cycle hint", () => {
		const header = new StartupHeader();
		header.render(
			startup({
				modelScope: [
					{ provider: "anthropic", id: "claude-sonnet", thinkingLevel: "high" },
					{ provider: "openai", id: "gpt" },
				],
			}),
			{ version: "1.2.3", quietStartup: false, cwd: "/workspace" },
		);

		const text = render(header);
		expect(text).toContain("Model scope: claude-sonnet:high, gpt");
		expect(text).toContain("to cycle");
	});
});
