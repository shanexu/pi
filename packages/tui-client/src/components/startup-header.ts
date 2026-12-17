/**
 * The startup header: pi logo, version, key hints, model scope notice, loaded resources and startup
 * diagnostics. Built from the server's startup state so the client can show what the session loaded.
 */
import { homedir } from "node:os";
import { isAbsolute, relative } from "node:path";
import type { StartupDiagnostic, StartupResourceItem, StartupState } from "@earendil-works/pi-protocol";
import { Container, Spacer } from "@earendil-works/pi-tui";
import { formatCrashStartupNotice } from "../crash-notice.ts";
import type { AppKeybinding } from "../keybindings.ts";
import { theme } from "../theme/theme.ts";
import { formatKeyText, keyHint, keyText, rawKeyHint } from "./keybinding-hints.ts";
import { piLogoLines, piWordmark, supportsPiLogo } from "./pi-logo.ts";
import { ThemedText } from "./themed-text.ts";

export interface StartupHeaderOptions {
	version: string;
	/** `true` hides the header, `false` includes loaded resource lists, `"header"` keeps header but hides lists. */
	quietStartup: boolean | "header";
	cwd: string;
}

function hint(keybinding: AppKeybinding, description: string): string {
	return keyHint(keybinding, description);
}

function displayPath(path: string, cwd: string): string {
	if (path.startsWith("<") || path.startsWith("builtin:")) return path;
	const home = homedir();
	if (isAbsolute(path)) {
		const rel = relative(cwd, path);
		if (rel && !rel.startsWith("..")) return rel;
		if (path.startsWith(home)) return `~${path.slice(home.length)}`;
	}
	return path;
}

function sectionTitle(category: StartupDiagnostic["category"]): string {
	switch (category) {
		case "skills":
			return "[Skill warnings]";
		case "prompts":
			return "[Prompt conflicts]";
		case "extensions":
			return "[Extension issues]";
		case "themes":
			return "[Theme conflicts]";
		case "runtime":
			return "[Startup]";
	}
}

function diagnosticLine(item: StartupDiagnostic, cwd: string): string {
	return `  ${item.type === "info" ? item.message : theme.fg("warning", item.message)}${
		item.path ? theme.fg("dim", ` (${displayPath(item.path, cwd)})`) : ""
	}`;
}

/** A resource list that shows compact names collapsed and paths expanded. */
class ResourceSection extends ThemedText {
	private readonly state: { expanded: boolean };

	constructor(
		title: string,
		items: readonly StartupResourceItem[],
		compact: (item: StartupResourceItem) => string,
		cwd: string,
		expanded: boolean,
	) {
		const state = { expanded };
		super(
			() =>
				state.expanded
					? `${theme.fg("mdHeading", `[${title}]`)}\n${items
							.map(
								(item) =>
									`  ${displayPath(item.path, cwd)}${item.source ? theme.fg("dim", ` (${item.source})`) : ""}`,
							)
							.join("\n")}`
					: `${theme.fg("mdHeading", `[${title}]`)}\n${theme.fg(
							"dim",
							`  ${items
								.map((item) => compact(item))
								.sort((a, b) => a.localeCompare(b))
								.join(", ")}`,
						)}`,
			1,
			0,
		);
		this.state = state;
	}

	setExpanded(expanded: boolean): void {
		this.state.expanded = expanded;
		this.invalidate();
	}
}

/** Owns the startup header container and renders the server's startup state into it. */
export class StartupHeader {
	readonly container = new Container();
	private readonly sections: ResourceSection[] = [];
	private header: ThemedText | undefined;
	private headerExpanded = false;
	private diagnostics: Array<{ category: StartupDiagnostic["category"]; items: StartupDiagnostic[] }> = [];

	/** Rebuilds the container from the latest startup state. */
	render(state: StartupState, options: StartupHeaderOptions): void {
		this.sections.length = 0;
		this.diagnostics = [];
		this.container.clear();
		const showHeader = options.quietStartup !== true;
		const showDetails = options.quietStartup === false;
		if (showHeader) this.addBuiltInHeader(options, showDetails);
		if (showDetails && state.modelScope.length > 0) this.addModelScope(state, showHeader);
		if (showDetails) this.addResources(state, options.cwd);
		this.addDiagnostics(state, options.cwd);
		this.addCrashNotice(state);
	}

	/** Sets the expansion of the header and every loaded resource section. */
	setExpanded(expanded: boolean): void {
		this.headerExpanded = expanded;
		this.header?.invalidate();
		for (const section of this.sections) section.setExpanded(expanded);
		this.container.invalidate();
	}

	/** Whether the header and resource lists are expanded. */
	get expanded(): boolean {
		return this.headerExpanded;
	}

	private addBuiltInHeader(options: StartupHeaderOptions, showDetails: boolean): void {
		const showLogo = supportsPiLogo();
		const withLogo = (hints: string): string => {
			if (!showLogo) return `${piWordmark()} ${theme.fg("dim", `v${options.version}`)}\n${hints}`;
			const [top, bottom] = piLogoLines();
			return `${top} ${theme.fg("dim", `v${options.version}`)}\n${bottom} ${hints}`;
		};
		const expandedInstructions = (): string =>
			[
				hint("app.interrupt", "to interrupt"),
				hint("app.clear", "to clear"),
				rawKeyHint(`${keyText("app.clear")} twice`, "to exit"),
				hint("app.exit", "to exit (empty)"),
				hint("app.suspend", "to suspend"),
				keyHint("tui.editor.deleteToLineEnd", "to delete to end"),
				hint("app.thinking.cycle", "to cycle thinking level"),
				rawKeyHint(`${keyText("app.model.cycleForward")}/${keyText("app.model.cycleBackward")}`, "to cycle models"),
				hint("app.model.select", "to select model"),
				hint("app.tools.expand", "to expand tools"),
				hint("app.thinking.toggle", "to expand thinking"),
				hint("app.editor.external", "for external editor"),
				rawKeyHint("/", "for commands"),
				rawKeyHint("!", "to run bash"),
				rawKeyHint("!!", "to run bash (no context)"),
				hint("app.message.followUp", "to queue follow-up"),
				hint("app.message.dequeue", "to edit all queued messages"),
				hint("app.clipboard.pasteImage", "to paste files on macOS, images, or text"),
				rawKeyHint("drop files", "to attach"),
			].join("\n");
		const compactInstructions = (): string =>
			[
				hint("app.interrupt", "interrupt"),
				rawKeyHint(`${keyText("app.clear")}/${keyText("app.exit")}`, "clear/exit"),
				rawKeyHint("/", "commands"),
				rawKeyHint("!", "bash"),
				hint("app.tools.expand", "more"),
			].join(theme.fg("muted", " · "));
		const compactOnboarding = (): string =>
			theme.fg(
				"dim",
				`Press ${keyText("app.tools.expand")} to show full startup help${showDetails ? " and loaded resources" : ""}.`,
			);
		const onboarding = (): string =>
			theme.fg("dim", "Pi can explain its own features and look up its docs. Ask it how to use or extend Pi.");
		this.header = new ThemedText(
			() =>
				this.headerExpanded
					? `${withLogo(expandedInstructions())}\n\n${onboarding()}`
					: `${withLogo(compactInstructions())}\n${compactOnboarding()}\n\n${onboarding()}`,
			1,
			0,
		);
		this.container.addChild(new Spacer(1));
		this.container.addChild(this.header);
		this.container.addChild(new Spacer(1));
	}

	private addResources(state: StartupState, cwd: string): void {
		const addSection = (
			title: string,
			items: readonly StartupResourceItem[],
			compact: (item: StartupResourceItem) => string,
		): void => {
			if (items.length === 0) return;
			const section = new ResourceSection(title, items, compact, cwd, this.headerExpanded);
			this.sections.push(section);
			this.container.addChild(section);
			this.container.addChild(new Spacer(1));
		};
		this.container.addChild(new Spacer(1));
		addSection("Context", state.context, (item) => displayPath(item.path, cwd));
		addSection("Skills", state.skills, (item) => item.name);
		addSection("Prompts", state.prompts, (item) => item.name);
		addSection("Extensions", state.extensions, (item) => item.name);
	}

	private addModelScope(state: StartupState, showHeader: boolean): void {
		const models = state.modelScope
			.map((item) => `${item.id}${item.thinkingLevel ? `:${item.thinkingLevel}` : ""}`)
			.join(", ");
		const cycleKeys = keyText("app.model.cycleForward");
		const cycleHint = cycleKeys
			? theme.fg("muted", ` (${formatKeyText(cycleKeys, { capitalize: true })} to cycle)`)
			: "";
		const notice = theme.fg("dim", `Model scope: ${models}${cycleHint}`);
		if (!showHeader) return;
		this.container.addChild(new ThemedText(() => notice, 1, 0));
		this.container.addChild(new Spacer(1));
	}

	private addCrashNotice(state: StartupState): void {
		const crash = state.crash;
		if (!crash) return;
		const notice = formatCrashStartupNotice(crash, "pi");
		const text =
			crash.extensionHint === undefined
				? theme.fg("warning", notice)
				: `${theme.fg("warning", notice)}\n${theme.fg("warning", crash.extensionHint)}`;
		this.container.addChild(new ThemedText(() => text, 1, 0));
		this.container.addChild(new Spacer(1));
	}

	private addDiagnostics(state: StartupState, cwd: string): void {
		for (const item of state.diagnostics) {
			let group = this.diagnostics.find((candidate) => candidate.category === item.category);
			if (!group) {
				group = { category: item.category, items: [] };
				this.diagnostics.push(group);
			}
			group.items.push(item);
		}
		for (const group of this.diagnostics) {
			const lines = group.items.map((item) => diagnosticLine(item, cwd)).join("\n");
			this.container.addChild(
				new ThemedText(() => `${theme.fg("warning", sectionTitle(group.category))}\n${lines}`, 1, 0),
			);
			this.container.addChild(new Spacer(1));
		}
	}
}
