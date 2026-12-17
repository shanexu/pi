/**
 * Wire shapes for the client's bug report flow: reading crash context, asking the session model
 * for a summary, and preparing and delivering the report bundle on the server machine.
 */
export interface WireBugReportContext {
	modelName: string;
	modelProvider?: string;
	gatewayHost: string;
	offline: boolean;
	crashes: number;
	sessionFile?: string;
}

export interface WireBugReportSummary {
	summary: string;
}

export interface WireBugReportPrepared {
	id: string;
}

export type WireBugReportDelivery = "upload" | "zip";

export type WireBugReportDeliveryResult =
	| { kind: "uploaded"; id: string }
	| { kind: "upload-failed"; error: string }
	| { kind: "zip"; id: string; path: string }
	| { kind: "failed"; error: string }
	| { kind: "cancelled" };
