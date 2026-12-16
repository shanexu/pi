/** The spinner row shown above the editor while the agent is streaming a turn. */
import type { Component, TUI } from "@earendil-works/pi-tui";
import { WorkingStatusIndicator } from "./status-indicator.ts";

export class WorkingIndicatorComponent implements Component {
	private readonly tui: TUI;
	private indicator: WorkingStatusIndicator | undefined;

	constructor(tui: TUI) {
		this.tui = tui;
	}

	/** Shows the spinner while streaming and stops its animation timer otherwise. */
	setStreaming(streaming: boolean): void {
		if (streaming === (this.indicator !== undefined)) {
			return;
		}
		if (streaming) {
			this.indicator = new WorkingStatusIndicator(this.tui, "Working...");
		} else {
			this.indicator?.dispose();
			this.indicator = undefined;
		}
	}

	invalidate(): void {
		this.indicator?.invalidate();
	}

	render(width: number): string[] {
		return this.indicator === undefined ? [] : this.indicator.render(width).slice(1);
	}
}
