/**
 * The session tree overlay and navigation flow: reads the tree, asks about branch summarization, stops a
 * running turn, navigates through the protocol, and applies the editor text the navigation returns.
 */
import { contentText } from "@earendil-works/pi-ai";
import type { WireSessionEntry, WireSessionTreeNode } from "@earendil-works/pi-protocol";
import type { TUI } from "@earendil-works/pi-tui";
import { type FilterMode, TreeSelectorComponent } from "./components/tree-selector.ts";
import { editorDialog, selectDialog } from "./extension-ui.ts";
import type { SelectorContext } from "./selectors.ts";

/** What the tree navigation flow needs beyond the selector context: clipboard, editor and indicator control. */
export interface TreeSelectorContext extends SelectorContext {
	copyText(text: string): Promise<boolean>;
	getEditorText(): string;
	setEditorText(text: string): void;
	/** Shows or clears the branch-summary spinner while navigation summarizes. */
	setBranchSummaryIndicator(active: boolean): void;
	/** Installs the editor's escape handler and returns the previous one. */
	setEscapeHandler(handler: (() => void) | undefined): (() => void) | undefined;
}

const TREE_OVERLAY = { anchor: "center", width: "100%", maxHeight: "100%" } as const;

type TreeOutcome = { kind: "cancel" } | { kind: "select"; entryId: string };

function findTreeNode(nodes: WireSessionTreeNode[], entryId: string): WireSessionTreeNode | undefined {
	for (const node of nodes) {
		if (node.entry.id === entryId) return node;
		const child = findTreeNode(node.children, entryId);
		if (child !== undefined) return child;
	}
	return undefined;
}

/** Where navigating to an entry moves the leaf and what text it contributes to the editor. */
function resolveNavigationTarget(entry: WireSessionEntry): { newLeafId: string | null; editorText?: string } {
	if (entry.type === "message" && entry.message.role === "user") {
		return { newLeafId: entry.parentId, editorText: contentText(entry.message.content, "") };
	}
	if (entry.type === "custom_message") {
		return { newLeafId: entry.parentId, editorText: contentText(entry.content, "") };
	}
	return { newLeafId: entry.id };
}

function showTreeOverlay(
	tui: TUI,
	ctx: TreeSelectorContext,
	tree: WireSessionTreeNode[],
	leafId: string | null,
	initialFilterMode: FilterMode,
	initialSelectedId?: string,
): Promise<TreeOutcome> {
	return new Promise((resolve) => {
		let handle: ReturnType<TUI["showOverlay"]> | undefined;
		let settled = false;
		const close = (outcome: TreeOutcome): void => {
			if (settled) return;
			settled = true;
			handle?.hide();
			resolve(outcome);
		};
		const selector = new TreeSelectorComponent(
			tree,
			leafId,
			tui.terminal.rows,
			(entryId) => close({ kind: "select", entryId }),
			() => close({ kind: "cancel" }),
			(entryId, label) => {
				void ctx
					.call({ type: "set_label", entryId, ...(label === undefined ? {} : { label }) })
					.catch((error: unknown) => {
						ctx.note(`Error: ${error instanceof Error ? error.message : String(error)}`);
					});
			},
			initialSelectedId,
			initialFilterMode,
		);
		selector.onCopy = (text) => {
			if (text === undefined || text.length === 0) {
				ctx.note("Selected entry has no text to copy");
				return;
			}
			void ctx
				.copyText(text)
				.then((copied) =>
					ctx.note(copied ? "Copied selected message to clipboard" : "Error: no clipboard available."),
				)
				.catch((error: unknown) => ctx.note(`Error: ${error instanceof Error ? error.message : String(error)}`));
		};
		handle = tui.showOverlay(selector, TREE_OVERLAY);
		tui.requestRender();
	});
}

/** Opens the session tree and drives navigation to the chosen entry; resolves with a status line, if any. */
export async function openTreeSelector(
	tui: TUI,
	ctx: TreeSelectorContext,
	initialSelectedId?: string,
): Promise<string | undefined> {
	const settings = await ctx.call({ type: "get_settings" });
	let selectedId = initialSelectedId;
	while (true) {
		const { tree, leafId } = await ctx.call({ type: "get_tree" });
		if (tree.length === 0) {
			return "No entries in session";
		}
		const outcome = await showTreeOverlay(tui, ctx, tree, leafId, settings.treeFilterMode, selectedId);
		if (outcome.kind === "cancel") {
			return undefined;
		}
		const entryId = outcome.entryId;
		const node = findTreeNode(tree, entryId);
		if (leafId === entryId && node !== undefined && resolveNavigationTarget(node.entry).newLeafId === entryId) {
			return "Already at this point";
		}

		let wantsSummary = false;
		let customInstructions: string | undefined;
		if (!settings.branchSummarySkipPrompt) {
			let cancelled = false;
			while (true) {
				const choice = await selectDialog(tui, "Summarize branch?", [
					"No summary",
					"Summarize",
					"Summarize with custom prompt",
				]);
				if (choice === undefined) {
					cancelled = true;
					break;
				}
				wantsSummary = choice !== "No summary";
				if (choice === "Summarize with custom prompt") {
					const instructions = await editorDialog(tui, "Custom summarization instructions");
					if (instructions === undefined) {
						continue;
					}
					customInstructions = instructions;
				}
				break;
			}
			if (cancelled) {
				selectedId = entryId;
				continue;
			}
		}

		let state = await ctx.call({ type: "get_state" });
		if (state.isStreaming) {
			const queued = await ctx.call({ type: "clear_queue" });
			const allQueued = [...queued.steering, ...queued.followUp];
			if (allQueued.length > 0) {
				const combined = [allQueued.join("\n\n"), ctx.getEditorText()]
					.filter((text) => text.trim().length > 0)
					.join("\n\n");
				ctx.setEditorText(combined);
			}
			await ctx.call({ type: "abort" });
			state = await ctx.call({ type: "get_state" });
		}
		if (state.isCompacting) {
			return "Wait for the current compaction or tree navigation to finish before navigating the session tree.";
		}

		const previousEscape = wantsSummary
			? ctx.setEscapeHandler(() => {
					void ctx.call({ type: "abort_branch_summary" }).catch(() => {});
				})
			: undefined;
		if (wantsSummary) {
			ctx.setBranchSummaryIndicator(true);
		}
		try {
			const result = await ctx.call({
				type: "navigate_tree",
				entryId,
				...(wantsSummary ? { summarize: true } : {}),
				...(customInstructions === undefined ? {} : { customInstructions }),
			});
			if (result.aborted) {
				ctx.note("Branch summarization cancelled");
				selectedId = entryId;
				continue;
			}
			if (result.cancelled) {
				return "Navigation cancelled";
			}
			if (result.editorText !== undefined && ctx.getEditorText().trim().length === 0) {
				ctx.setEditorText(result.editorText);
			}
			return "Navigated to selected point";
		} catch (error) {
			return `Error: ${error instanceof Error ? error.message : String(error)}`;
		} finally {
			if (wantsSummary) {
				ctx.setBranchSummaryIndicator(false);
				ctx.setEscapeHandler(previousEscape);
			}
		}
	}
}
