/**
 * Wire shapes for provider login and logout: the provider options both selectors read, the events and
 * prompts a running login emits, and the notices it reports back when it settles.
 */

export type WireAuthType = "api_key" | "oauth";

export type WireAuthProviderStatus =
	| { kind: "configured"; type: WireAuthType; source?: string }
	| { kind: "unresolved" };

/** One provider and auth type the login selector offers. */
export interface WireLoginProvider {
	id: string;
	name: string;
	authType: WireAuthType;
	/** Name of the auth method, shown beside the provider status. */
	methodName?: string;
	loginLabel?: string;
	signedInLabel?: string;
	subscription?: boolean;
	/** Unset when nothing is configured. */
	status?: WireAuthProviderStatus;
	/** False when authentication is configured outside pi, so there is no interactive login. */
	hasLogin: boolean;
}

/** One stored credential the logout selector offers. */
export interface WireLogoutProvider {
	id: string;
	name: string;
	authType: WireAuthType;
	subscription?: boolean;
}

export interface WireAuthPromptOption {
	id: string;
	label: string;
	description?: string;
}

/** A question a running login asks the user; the client answers it with an auth_response record. */
export type WireAuthPrompt =
	| { type: "text" | "secret" | "manual_code"; message: string; placeholder?: string }
	| { type: "select"; message: string; options: readonly WireAuthPromptOption[] };

export interface WireAuthInfoLink {
	url: string;
	label?: string;
}

/** A step update a running login sends to the dialog. */
export type WireAuthEvent =
	| { type: "info"; message: string; links?: readonly WireAuthInfoLink[] }
	| { type: "auth_url"; url: string; instructions?: string }
	| {
			type: "device_code";
			userCode: string;
			verificationUri: string;
			openBrowserOnConfirm?: boolean;
			copyCodeOnConfirm?: boolean;
			intervalSeconds?: number;
			expiresInSeconds?: number;
	  }
	| { type: "progress"; message: string };

export type WireAuthNoticeLevel = "status" | "warning" | "error";

/** One outcome line of a finished login or logout. */
export interface WireAuthNotice {
	level: WireAuthNoticeLevel;
	message: string;
}

/** What a successful login or logout command answers with. */
export interface WireAuthResult {
	notices: WireAuthNotice[];
}

/** A client's answer to one auth prompt: a value, or cancellation of the login. */
export type WireAuthPromptResponse = { value: string } | { cancelled: true };
