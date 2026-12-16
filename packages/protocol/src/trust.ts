/** The project trust state and the decisions the trust selector saves. */

/** One saved trust decision; null removes the entry for the path. */
export interface WireTrustUpdate {
	path: string;
	decision: boolean | null;
}

export interface WireTrustStoreEntry {
	path: string;
	decision: boolean;
}

export interface WireTrustOption {
	label: string;
	trusted: boolean;
	updates: WireTrustUpdate[];
	savedPath?: string;
}

/** What get_trust reports and the trust selector shows. */
export interface WireTrustState {
	cwd: string;
	savedDecision: WireTrustStoreEntry | null;
	projectTrusted: boolean;
	options: WireTrustOption[];
}
