/**
 * The client-side auth flows: provider selectors, the login dialog, prompt answers, cancellation, and logout.
 */
import type {
	Command,
	WireAuthPromptResponse,
	WireLoginProvider,
	WireLogoutProvider,
} from "@earendil-works/pi-protocol";
import { TuiMainScreen } from "@earendil-works/pi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { AuthFlow, type AuthFlowContext } from "../src/auth-flow.ts";
import type { CommandHost } from "../src/commands/host.ts";
import { initTheme } from "../src/theme/theme.ts";

interface Deferred<T> {
	promise: Promise<T>;
	resolve(value: T): void;
	reject(error: Error): void;
}

function deferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

const oauthProvider: WireLoginProvider = {
	id: "example",
	name: "Example",
	authType: "oauth",
	methodName: "OAuth",
	loginLabel: "Sign in with Example subscription",
	subscription: true,
	status: { kind: "configured", type: "oauth", source: "OAuth" },
	hasLogin: true,
};

interface Fixture {
	tui: TuiMainScreen;
	terminal: VirtualTerminal;
	flow: AuthFlow;
	ctx: AuthFlowContext & {
		calls: Command[];
		responses: Array<{ loginId: string; promptId: string; response: WireAuthPromptResponse }>;
		cancels: string[];
		noted: string[];
	};
	login: Deferred<{ notices: Array<{ level: "status"; message: string }> }>;
}

function fixture(
	loginProviders: WireLoginProvider[] = [oauthProvider],
	logoutProviders: WireLogoutProvider[] = [],
): Fixture {
	initTheme(undefined, false);
	const terminal = new VirtualTerminal(100, 30);
	const tui = new TuiMainScreen(terminal, false);
	tui.start();
	const calls: Command[] = [];
	const responses: Array<{ loginId: string; promptId: string; response: WireAuthPromptResponse }> = [];
	const cancels: string[] = [];
	const noted: string[] = [];
	const login = deferred<{ notices: Array<{ level: "status"; message: string }> }>();
	const ctx = {
		tui,
		calls,
		responses,
		cancels,
		noted,
		call: (async (command: Command) => {
			calls.push(command);
			switch (command.type) {
				case "get_login_providers":
					return { providers: loginProviders };
				case "get_logout_providers":
					return { providers: logoutProviders };
				case "login":
					return login.promise;
				case "logout":
					return { notices: [{ level: "status", message: "Logged out of Example" }] };
				default:
					throw new Error(`unexpected command ${command.type}`);
			}
		}) as CommandHost["call"],
		respond: (loginId: string, promptId: string, response: WireAuthPromptResponse) => {
			responses.push({ loginId, promptId, response });
		},
		cancel: (loginId: string) => {
			cancels.push(loginId);
		},
		note: (text: string) => {
			noted.push(text);
		},
	};
	const flow = new AuthFlow(ctx);
	return { tui, terminal, flow, ctx, login };
}

async function waitFor(tui: TuiMainScreen, condition: () => boolean, timeoutMs = 2000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) {
			throw new Error("the auth flow did not render");
		}
		tui.renderNow();
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

function screen(f: Fixture): string {
	return f.terminal.getViewport().join("\n");
}

function loginCommand(f: Fixture): Extract<Command, { type: "login" }> {
	const command = f.ctx.calls.find(
		(candidate): candidate is Extract<Command, { type: "login" }> => candidate.type === "login",
	);
	if (command === undefined) throw new Error("no login command");
	return command;
}

describe("AuthFlow", () => {
	beforeEach(() => {
		initTheme(undefined, false);
	});

	it("walks the selectors, shows auth events, and answers a text prompt", async () => {
		const f = fixture();
		const done = f.flow.login();
		await waitFor(f.tui, () => screen(f).includes("Select authentication method:"));
		f.terminal.sendInput("\r");
		await waitFor(f.tui, () => screen(f).includes("Select provider to configure:"));
		f.terminal.sendInput("\r");
		await waitFor(f.tui, () => f.ctx.calls.some((command) => command.type === "login"));
		const command = loginCommand(f);
		expect(command.providerId).toBe("example");
		expect(command.authType).toBe("oauth");

		f.flow.handleRecord({
			type: "auth_event",
			seq: 1,
			loginId: command.loginId,
			event: { type: "auth_url", url: "https://example.com/auth", instructions: "Open this URL" },
		});
		await waitFor(f.tui, () => screen(f).includes("https://example.com/auth"));
		f.flow.handleRecord({
			type: "auth_prompt",
			seq: 2,
			loginId: command.loginId,
			promptId: "p1",
			prompt: { type: "text", message: "Paste the code", placeholder: "code" },
		});
		await waitFor(f.tui, () => screen(f).includes("Paste the code"));
		f.terminal.sendInput("code-123");
		f.terminal.sendInput("\r");
		await waitFor(f.tui, () => f.ctx.responses.length === 1);
		expect(f.ctx.responses[0]).toEqual({
			loginId: command.loginId,
			promptId: "p1",
			response: { value: "code-123" },
		});
		f.login.resolve({ notices: [{ level: "status", message: "Logged in to Example" }] });
		await done;
		expect(f.ctx.noted).toEqual(["Logged in to Example"]);
		f.tui.stop();
	});

	it("answers a select prompt and restores the dialog afterwards", async () => {
		const f = fixture();
		const done = f.flow.login();
		await waitFor(f.tui, () => screen(f).includes("Select authentication method:"));
		f.terminal.sendInput("\r");
		await waitFor(f.tui, () => screen(f).includes("Select provider to configure:"));
		f.terminal.sendInput("\r");
		await waitFor(f.tui, () => f.ctx.calls.some((command) => command.type === "login"));
		const command = loginCommand(f);
		f.flow.handleRecord({
			type: "auth_prompt",
			seq: 1,
			loginId: command.loginId,
			promptId: "p1",
			prompt: {
				type: "select",
				message: "Choose an account",
				options: [
					{ id: "a", label: "Account A" },
					{ id: "b", label: "Account B" },
				],
			},
		});
		await waitFor(f.tui, () => screen(f).includes("Choose an account"));
		expect(screen(f)).not.toContain("Sign in with Example subscription");
		f.terminal.sendInput("\x1b[B");
		f.terminal.sendInput("\r");
		await waitFor(f.tui, () => f.ctx.responses.length === 1);
		expect(f.ctx.responses[0]?.response).toEqual({ value: "b" });
		await waitFor(f.tui, () => screen(f).includes("Sign in with Example subscription"));
		f.login.resolve({ notices: [] });
		await done;
		f.tui.stop();
	});

	it("cancels the running login and returns to the provider selector", async () => {
		const f = fixture();
		const done = f.flow.login();
		await waitFor(f.tui, () => screen(f).includes("Select authentication method:"));
		f.terminal.sendInput("\r");
		await waitFor(f.tui, () => screen(f).includes("Select provider to configure:"));
		f.terminal.sendInput("\r");
		await waitFor(f.tui, () => f.ctx.calls.some((command) => command.type === "login"));
		const command = loginCommand(f);
		f.terminal.sendInput("\x1b");
		await waitFor(f.tui, () => f.ctx.cancels.length === 1);
		expect(f.ctx.cancels[0]).toBe(command.loginId);
		f.login.reject(new Error("Login cancelled"));
		await waitFor(f.tui, () => screen(f).includes("Select provider to configure:"));
		expect(f.ctx.noted).toEqual([]);
		f.terminal.sendInput("\x1b");
		await done;
		f.tui.stop();
	});

	it("logs out a stored credential", async () => {
		const f = fixture([oauthProvider], [{ id: "example", name: "Example", authType: "oauth", subscription: true }]);
		const done = f.flow.logout();
		await waitFor(f.tui, () => screen(f).includes("Select provider to logout:"));
		f.terminal.sendInput("\r");
		await done;
		expect(f.ctx.calls.find((command) => command.type === "logout")).toEqual({
			type: "logout",
			providerId: "example",
			authType: "oauth",
		});
		expect(f.ctx.noted).toEqual(["Logged out of Example"]);
		f.tui.stop();
	});

	it("reports an empty credential list without opening a selector", async () => {
		const f = fixture([], []);
		await f.flow.logout();
		expect(f.ctx.noted).toEqual([
			"No stored credentials to remove. /logout only removes credentials saved by /login; environment variables and models.json config are unchanged.",
		]);
		f.tui.stop();
	});
});
