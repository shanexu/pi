/** Project trust overlay: reads the trust state through the protocol and saves through `set_trust`. */
import type { OverlayHandle, TUI } from "@earendil-works/pi-tui";
import { TrustSelectorComponent } from "./components/trust-selector.ts";
import { SELECTOR_OVERLAY, type SelectorContext } from "./selectors.ts";

/** Opens the trust selector; a saved choice resolves with a status line, cancel resolves undefined. */
export async function openTrustSelector(tui: TUI, ctx: Pick<SelectorContext, "call">): Promise<string | undefined> {
	const state = await ctx.call({ type: "get_trust" });
	return new Promise((resolve) => {
		let handle: OverlayHandle | undefined;
		let finished = false;
		let saving = false;
		const close = (text?: string): void => {
			if (finished) return;
			finished = true;
			handle?.hide();
			resolve(text);
		};
		const selector = new TrustSelectorComponent({
			state,
			onSelect: (selection) => {
				if (saving) return;
				saving = true;
				void ctx
					.call({ type: "set_trust", updates: selection.updates })
					.then(() =>
						close(
							`Saved trust decision: ${selection.trusted ? "trusted" : "untrusted"}. Restart pi for this to take effect.`,
						),
					)
					.catch((error: unknown) => close(`Error: ${error instanceof Error ? error.message : String(error)}`));
			},
			onCancel: () => close(),
		});
		handle = tui.showOverlay(selector, SELECTOR_OVERLAY);
		tui.requestRender();
	});
}
