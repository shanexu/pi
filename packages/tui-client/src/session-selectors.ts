/** Session selector and fork-from-message overlays the attached client opens through protocol commands. */
import type { OverlayHandle, TUI } from "@earendil-works/pi-tui";
import type { CommandHost } from "./commands/host.ts";
import { type SessionInfo, sessionInfoFromWire } from "./components/session-info.ts";
import { SessionSelectorComponent } from "./components/session-selector.ts";
import { UserMessageSelectorComponent } from "./components/user-message-selector.ts";
import { SELECTOR_OVERLAY } from "./selectors.ts";

export interface SessionSelectorContext {
	call: CommandHost["call"];
	/** Replaces the editor text after a fork copies the selected message. */
	setEditorText(text: string): void;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Opens the resume-session selector; switching sessions resolves with a status line. */
export async function openSessionSelector(
	tui: TUI,
	ctx: Pick<SessionSelectorContext, "call">,
): Promise<string | undefined> {
	const state = await ctx.call({ type: "get_state" });
	return new Promise((resolve) => {
		let handle: OverlayHandle | undefined;
		let finished = false;
		let switching = false;
		const close = (text?: string): void => {
			if (finished) return;
			finished = true;
			handle?.hide();
			resolve(text);
		};
		const loadCurrent = async (): Promise<SessionInfo[]> => {
			const result = await ctx.call({ type: "get_sessions", scope: "current" });
			return result.sessions.map(sessionInfoFromWire);
		};
		const loadAll = async (): Promise<SessionInfo[]> => {
			const result = await ctx.call({ type: "get_sessions", scope: "all" });
			return result.sessions.map(sessionInfoFromWire);
		};
		const selector = new SessionSelectorComponent(
			loadCurrent,
			loadAll,
			(sessionPath) => {
				if (switching) return;
				switching = true;
				void ctx
					.call({ type: "switch_session", sessionPath })
					.then((result) => close(result.cancelled ? undefined : "Resumed session"))
					.catch((error: unknown) => close(`Error: ${errorText(error)}`));
			},
			() => close(),
			() => close(),
			() => tui.requestRender(),
			{
				renameSession: async (sessionPath, name) => {
					await ctx.call({ type: "rename_session", sessionPath, name: name ?? "" });
				},
				deleteSession: async (sessionPath) => {
					try {
						return await ctx.call({ type: "delete_session", sessionPath });
					} catch (error) {
						return { ok: false, method: "unlink", error: errorText(error) };
					}
				},
				showRenameHint: true,
			},
			state.sessionFile,
		);
		handle = tui.showOverlay(selector, SELECTOR_OVERLAY);
		tui.requestRender();
	});
}

/** Opens the fork-from-message selector; forking copies the selected message into the editor. */
export async function openForkSelector(tui: TUI, ctx: SessionSelectorContext): Promise<string | undefined> {
	const { messages } = await ctx.call({ type: "get_fork_messages" });
	if (messages.length === 0) {
		return "No messages to fork from";
	}
	return new Promise((resolve) => {
		let handle: OverlayHandle | undefined;
		let finished = false;
		let forking = false;
		const close = (text?: string): void => {
			if (finished) return;
			finished = true;
			handle?.hide();
			resolve(text);
		};
		const initialSelected = messages[messages.length - 1];
		const selector = new UserMessageSelectorComponent(
			messages.map((message) => ({ id: message.entryId, text: message.text })),
			(entryId) => {
				if (forking) return;
				forking = true;
				void ctx
					.call({ type: "fork", entryId })
					.then((result) => {
						if (result.cancelled) {
							close();
							return;
						}
						ctx.setEditorText(result.text ?? "");
						close("Forked to new session");
					})
					.catch((error: unknown) => close(`Error: ${errorText(error)}`));
			},
			() => close(),
			initialSelected?.entryId,
		);
		handle = tui.showOverlay(selector, SELECTOR_OVERLAY);
		tui.requestRender();
	});
}
