/** The project trust view the client's trust selector reads and saves through the server. */
import type { WireTrustOption, WireTrustState, WireTrustUpdate } from "@earendil-works/pi-protocol";
import type { AgentSession } from "../../core/agent-session.ts";
import { getProjectTrustOptions, ProjectTrustStore } from "../../core/trust-manager.ts";

/** Reads the trust decision, project trust and selector options for the session's cwd. */
export function buildTrustState(session: AgentSession, agentDir: string): WireTrustState {
	const cwd = session.sessionManager.getCwd();
	const saved = new ProjectTrustStore(agentDir).getEntry(cwd);
	const options: WireTrustOption[] = getProjectTrustOptions(cwd).map((option) => {
		const wire: WireTrustOption = {
			label: option.label,
			trusted: option.trusted,
			updates: option.updates.map(wireTrustUpdate),
		};
		if (option.savedPath !== undefined) wire.savedPath = option.savedPath;
		return wire;
	});
	return {
		cwd,
		savedDecision: saved === null ? null : { path: saved.path, decision: saved.decision },
		projectTrusted: session.settingsManager.isProjectTrusted(),
		options,
	};
}

/** Saves the selected trust updates and returns the new trust state. */
export function applyTrustUpdates(session: AgentSession, agentDir: string, updates: WireTrustUpdate[]): WireTrustState {
	new ProjectTrustStore(agentDir).setMany(updates.map(wireTrustUpdate));
	return buildTrustState(session, agentDir);
}

function wireTrustUpdate(update: WireTrustUpdate): WireTrustUpdate {
	return { path: update.path, decision: update.decision };
}
