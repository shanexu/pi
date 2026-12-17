/**
 * RPC protocol types for headless operation.
 *
 * Commands are sent as JSON lines on stdin.
 * Responses and events are emitted as JSON lines on stdout.
 */

// The command union and response data are the wire protocol's; these names keep v1 imports valid.
import type {
	CommandResultOf,
	DataCommandType,
	ExtensionUIBlockedKind,
	NoDataCommandType,
	Command as RpcCommand,
	SlashCommand as RpcSlashCommand,
	WireSessionRuntimeState,
} from "@earendil-works/pi-protocol";

export type { RpcCommand, RpcSlashCommand };

// ============================================================================
// RPC State
// ============================================================================

export type RpcSessionState = WireSessionRuntimeState;

// ============================================================================
// RPC Responses (stdout)
// ============================================================================

// Success responses with data: one member per command the protocol types.
export type RpcResponse =
	| {
			[K in DataCommandType]: {
				id?: string;
				type: "response";
				command: K;
				success: true;
				data: CommandResultOf<K>;
			};
	  }[DataCommandType]
	| { [K in NoDataCommandType]: { id?: string; type: "response"; command: K; success: true } }[NoDataCommandType]
	// Error response (any command can fail)
	| { id?: string; type: "response"; command: string; success: false; error: string };

// ============================================================================
// Extension UI Events (stdout)
// ============================================================================

/** Emitted when an extension needs user input */
export type RpcExtensionUIRequest =
	| {
			type: "extension_ui_request";
			id: string;
			method: "select";
			title: string;
			options: string[];
			timeout?: number;
			blockedKind?: ExtensionUIBlockedKind;
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "confirm";
			title: string;
			message: string;
			timeout?: number;
			blockedKind?: ExtensionUIBlockedKind;
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "input";
			title: string;
			placeholder?: string;
			timeout?: number;
			blockedKind?: ExtensionUIBlockedKind;
	  }
	| { type: "extension_ui_request"; id: string; method: "editor"; title: string; prefill?: string }
	| {
			type: "extension_ui_request";
			id: string;
			method: "notify";
			message: string;
			notifyType?: "info" | "warning" | "error";
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "setStatus";
			statusKey: string;
			statusText: string | undefined;
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "setWidget";
			widgetKey: string;
			widgetLines: string[] | undefined;
			widgetPlacement?: "aboveEditor" | "belowEditor";
	  }
	| { type: "extension_ui_request"; id: string; method: "setTitle"; title: string }
	| { type: "extension_ui_request"; id: string; method: "set_editor_text"; text: string };

// ============================================================================
// Extension UI Commands (stdin)
// ============================================================================

/** Response to an extension UI request */
export type RpcExtensionUIResponse =
	| { type: "extension_ui_response"; id: string; value: string }
	| { type: "extension_ui_response"; id: string; confirmed: boolean }
	| { type: "extension_ui_response"; id: string; cancelled: true };

// ============================================================================
// Helper type for extracting command types
// ============================================================================

export type RpcCommandType = RpcCommand["type"];
