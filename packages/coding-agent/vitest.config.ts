import { defineConfig, mergeConfig } from "vitest/config";
import baseConfig, { workspaceSourcePaths } from "../../vitest.base.ts";

export default mergeConfig(
	baseConfig,
	defineConfig({
		test: {
			globals: true,
			environment: "node",
			testTimeout: 30000,
			// Tests run offline by default; opt in with allowNetwork() from test/test-network-env.ts.
			env: { PI_OFFLINE: "1" },
			unstubEnvs: true,
			reporters: process.env.GITHUB_ACTIONS ? ["dot", "github-actions"] : ["dot"],
			silent: "passed-only",
			server: {
				deps: {
					external: [/@silvia-odwyer\/photon-node/],
				},
			},
		},
		resolve: {
			alias: [
				{ find: /^@earendil-works\/pi-ai$/, replacement: workspaceSourcePaths.aiIndex },
				{ find: /^@earendil-works\/pi-agent-core$/, replacement: workspaceSourcePaths.agentIndex },
				{ find: /^@earendil-works\/pi-protocol$/, replacement: workspaceSourcePaths.protocolIndex },
				{ find: /^@earendil-works\/pi-tui-client$/, replacement: workspaceSourcePaths.tuiClientIndex },
				{ find: /^@earendil-works\/pi-tui-client\/theme$/, replacement: workspaceSourcePaths.tuiClientTheme },
				{ find: /^@earendil-works\/pi-tui-client\/theme-schema$/, replacement: workspaceSourcePaths.tuiClientThemeSchema },
				{ find: /^@earendil-works\/pi-tui-client\/theme\/system-theme$/, replacement: workspaceSourcePaths.tuiClientSystemTheme },
				{ find: /^@earendil-works\/pi-tui-client\/theme\/syntax-highlight$/, replacement: workspaceSourcePaths.tuiClientSyntaxHighlight },
				{
					find: /^@earendil-works\/pi-tui-client\/(.+)$/,
					replacement: `${workspaceSourcePaths.tuiClientSrc}/$1.ts`,
				},
				{ find: /^@mariozechner\/pi-ai$/, replacement: workspaceSourcePaths.aiIndex },
				{ find: /^@mariozechner\/pi-ai\/oauth$/, replacement: workspaceSourcePaths.aiOAuth },
				{ find: /^@mariozechner\/pi-agent-core$/, replacement: workspaceSourcePaths.agentIndex },
				{ find: /^@mariozechner\/pi-tui$/, replacement: workspaceSourcePaths.tuiIndex },
			],
		},
	}),
);
