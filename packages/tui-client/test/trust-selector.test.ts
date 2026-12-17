/**
 * The trust selector renders the server's trust state and reports the chosen updates.
 */

import type { WireTrustState } from "@earendil-works/pi-protocol";
import { setKeybindings } from "@earendil-works/pi-tui";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TrustSelectorComponent } from "../src/components/trust-selector.ts";
import { KeybindingsManager } from "../src/keybindings-manager.ts";
import { initTheme } from "../src/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function trustState(overrides: Partial<WireTrustState> = {}): WireTrustState {
	const cwd = overrides.cwd ?? "/project";
	const parent = cwd.slice(0, cwd.lastIndexOf("/")) || "/";
	const options: WireTrustState["options"] = [
		{
			label: "Trust",
			trusted: true,
			updates: [{ path: cwd, decision: true }],
			savedPath: cwd,
		},
		{
			label: `Trust parent folder (${parent})`,
			trusted: true,
			updates: [
				{ path: parent, decision: true },
				{ path: cwd, decision: null },
			],
			savedPath: parent,
		},
		{
			label: "Do not trust",
			trusted: false,
			updates: [{ path: cwd, decision: false }],
			savedPath: cwd,
		},
	];
	return {
		cwd,
		savedDecision: null,
		projectTrusted: false,
		options,
		...overrides,
	};
}

describe("TrustSelectorComponent", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		setKeybindings(new KeybindingsManager());
	});

	it("keeps the saved trusted decision marked while browsing", () => {
		const selector = new TrustSelectorComponent({
			state: trustState({
				savedDecision: { path: "/project", decision: true },
				projectTrusted: true,
			}),
			onSelect: () => {},
			onCancel: () => {},
		});

		let output = stripAnsi(selector.render(120).join("\n"));
		expect(output).toContain("Saved decision: trusted (/project)");
		expect(output).toContain("Current session: trusted");
		expect(output).toContain("→ ✓ Trust");

		selector.handleInput("\x1b[B");
		output = stripAnsi(selector.render(120).join("\n"));
		expect(output).toContain("✓ Trust");
		expect(output).toContain("→   Trust parent folder (/)");
		expect(output).not.toContain("✓ Do not trust");
	});

	it("selects a trust decision", () => {
		const onSelect = vi.fn();
		const selector = new TrustSelectorComponent({
			state: trustState(),
			onSelect,
			onCancel: () => {},
		});

		selector.handleInput("\n");

		expect(onSelect).toHaveBeenCalledWith({ trusted: true, updates: [{ path: "/project", decision: true }] });
	});

	it("labels saved ancestor decisions as inherited", () => {
		const selector = new TrustSelectorComponent({
			state: trustState({
				cwd: "/parent/project/nested",
				savedDecision: { path: "/parent", decision: true },
				projectTrusted: true,
			}),
			onSelect: () => {},
			onCancel: () => {},
		});

		const output = stripAnsi(selector.render(120).join("\n"));

		expect(output).toContain("Saved decision: trusted (inherited from /parent)");
	});

	it("adds a trust parent option", () => {
		const onSelect = vi.fn();
		const selector = new TrustSelectorComponent({
			state: trustState({
				cwd: "/parent/project",
				savedDecision: { path: "/parent", decision: true },
				projectTrusted: true,
			}),
			onSelect,
			onCancel: () => {},
		});

		const output = stripAnsi(selector.render(120).join("\n"));
		expect(output).toContain("Saved decision: trusted (inherited from /parent)");
		expect(output).toContain("✓ Trust parent folder (/parent)");

		selector.handleInput("\n");

		expect(onSelect).toHaveBeenCalledWith({
			trusted: true,
			updates: [
				{ path: "/parent", decision: true },
				{ path: "/parent/project", decision: null },
			],
		});
	});
});
