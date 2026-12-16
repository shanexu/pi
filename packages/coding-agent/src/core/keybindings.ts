import {
	KeybindingsManager as ClientKeybindingsManager,
	loadKeybindingsFile,
} from "@earendil-works/pi-tui-client/keybindings-manager";
import { join } from "path";
import { getAgentDir } from "../config.ts";

export {
	APP_KEYBINDINGS,
	type AppKeybinding,
	type AppKeybindings,
	KEYBINDINGS,
	type Keybinding,
	type KeybindingsConfig,
	type KeyId,
	migrateKeybindingsConfig,
	useWindowsKeybindings,
} from "@earendil-works/pi-tui-client/keybindings-manager";

/** The agent's keymap: the client's merged bindings loaded from the agent directory. */
export class KeybindingsManager extends ClientKeybindingsManager {
	static override create(agentDir: string = getAgentDir()): KeybindingsManager {
		const configPath = join(agentDir, "keybindings.json");
		const { bindings, error } = loadKeybindingsFile(configPath);
		return new KeybindingsManager(bindings, configPath, error);
	}
}
