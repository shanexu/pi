/**
 * The attached client's /login and /logout flows: provider selectors, the login dialog, and the auth records
 * the session server exchanges with them while a login runs.
 */

import { randomUUID } from "node:crypto";
import type { OAuthDeviceCodeInfo } from "@earendil-works/pi-ai";
import type {
	AuthPromptRecord,
	ServerRecord,
	WireAuthEvent,
	WireAuthPromptResponse,
	WireLoginProvider,
	WireLogoutProvider,
} from "@earendil-works/pi-protocol";
import type { OverlayHandle, TUI } from "@earendil-works/pi-tui";
import type { CommandHost } from "./commands/host.ts";
import { ExtensionSelectorComponent } from "./components/extension-selector.ts";
import { LoginDialogComponent } from "./components/login-dialog.ts";
import {
	type AuthSelectorProvider,
	formatAuthSelectorProviderStatus,
	OAuthSelectorComponent,
} from "./components/oauth-selector.ts";
import { createLoginMenuSelector } from "./components/radius-login-selector.ts";
import { RADIUS_PROVIDER_ID } from "./preferred-providers.ts";
import { findMatchingProviders } from "./provider-matching.ts";
import { SELECTOR_OVERLAY } from "./selectors.ts";

const RADIUS_LOGIN_INTRO = "Radius is a service crafted for Pi by the builders of Pi, Earendil Works";
const LOGIN_TIMEOUT_MS = 30 * 60_000;

export interface AuthFlowContext {
	tui: TUI;
	call: CommandHost["call"];
	respond: (loginId: string, promptId: string, response: WireAuthPromptResponse) => void;
	cancel: (loginId: string) => void;
	note: (text: string) => void;
}

interface ActiveLogin {
	loginId: string;
	provider: WireLoginProvider;
	dialog: LoginDialogComponent;
	dialogHandle: OverlayHandle;
	selector?: ExtensionSelectorComponent;
	selectorHandle?: OverlayHandle;
	promptId?: string;
	cancelled: boolean;
	closed: boolean;
}

/** Runs the client half of login/logout against a session server that owns the credentials. */
export class AuthFlow {
	private readonly ctx: AuthFlowContext;
	private active: ActiveLogin | undefined;

	constructor(ctx: AuthFlowContext) {
		this.ctx = ctx;
	}

	/** Starts `/login`, optionally matching a provider reference directly. */
	async login(providerRef?: string): Promise<void> {
		if (providerRef === undefined || providerRef.trim().length === 0) {
			await this.showLoginAuthTypeSelector();
			return;
		}
		let providers: WireLoginProvider[];
		try {
			providers = (await this.ctx.call({ type: "get_login_providers" })).providers;
		} catch (error) {
			this.ctx.note(errorMessage(error));
			return;
		}
		const matches = findMatchingProviders(providers, providerRef);
		if (matches.length === 1) {
			await this.startProviderLogin(matches[0] as WireLoginProvider);
			return;
		}
		if (matches.length > 1 && new Set(matches.map((provider) => provider.id)).size === 1) {
			await this.showLoginAuthTypeSelector(matches);
			return;
		}
		await this.showLoginProviderSelector(undefined, providerRef);
	}

	/** Opens the stored-credential selector and removes the chosen provider's credential. */
	async logout(): Promise<void> {
		let providers: WireLogoutProvider[];
		try {
			providers = (await this.ctx.call({ type: "get_logout_providers" })).providers;
		} catch (error) {
			this.ctx.note(errorMessage(error));
			return;
		}
		if (providers.length === 0) {
			this.ctx.note(
				"No stored credentials to remove. /logout only removes credentials saved by /login; environment variables and models.json config are unchanged.",
			);
			return;
		}
		const selectorProviders = providers.map(toLogoutSelectorProvider);
		const picked = await this.pickProvider("logout", selectorProviders);
		if (picked === undefined) return;
		const provider = providers.find(
			(candidate) => candidate.id === picked.id && candidate.authType === picked.authType,
		);
		if (provider === undefined) return;
		try {
			const result = await this.ctx.call({
				type: "logout",
				providerId: provider.id,
				authType: provider.authType,
			});
			for (const notice of result.notices) this.ctx.note(notice.message);
		} catch (error) {
			this.ctx.note(errorMessage(error));
		}
	}

	/** Handles the auth records the server sends while a login is active. */
	handleRecord(record: ServerRecord): void {
		switch (record.type) {
			case "auth_prompt":
				this.handlePrompt(record);
				return;
			case "auth_prompt_cancel":
				this.handlePromptCancel(record.loginId, record.promptId);
				return;
			case "auth_event": {
				const active = this.active;
				if (active === undefined || active.loginId !== record.loginId) return;
				this.applyEvent(active.dialog, record.event);
				return;
			}
			case "auth_notice":
				this.ctx.note(record.notice.message);
				return;
			default:
				return;
		}
	}

	/** Closes any auth overlay, for a session reset or connection close. */
	close(): void {
		const active = this.active;
		if (active === undefined) return;
		active.closed = true;
		this.active = undefined;
		this.clearPromptSelector(active);
		active.dialogHandle.hide();
		this.ctx.tui.requestRender();
	}

	private async fetchLoginProviders(): Promise<WireLoginProvider[] | undefined> {
		try {
			return (await this.ctx.call({ type: "get_login_providers" })).providers;
		} catch (error) {
			this.ctx.note(errorMessage(error));
			return undefined;
		}
	}

	private async showLoginAuthTypeSelector(providers?: WireLoginProvider[]): Promise<void> {
		const isTopLevel = providers === undefined;
		let all = providers;
		if (all === undefined) {
			all = await this.fetchLoginProviders();
			if (all === undefined) return;
		}
		const radiusOption = isTopLevel
			? all.find((provider) => provider.id === RADIUS_PROVIDER_ID && provider.authType === "oauth")
			: undefined;
		const oauthProvider = all.find((provider) => provider.authType === "oauth");
		const oauthLabel = oauthProvider?.loginLabel ?? "Sign in with an account";
		const apiKeyLabel = "Sign in with an API key";
		const options = [oauthLabel, apiKeyLabel];
		let radius: { option: WireLoginProvider; label: string; text: string } | undefined;
		if (radiusOption !== undefined) {
			const text = `Sign in with ${radiusOption.name}`;
			const label = `${text}${formatAuthSelectorProviderStatus(toSelectorProvider(radiusOption))}`;
			options.push(label);
			radius = { option: radiusOption, label, text };
		}
		if (providers !== undefined && options.length === 1) {
			const only = providers[0];
			if (only !== undefined) await this.startProviderLogin(only);
			return;
		}
		const title =
			providers === undefined
				? "Select authentication method:"
				: `Select authentication method for ${providers[0]?.name ?? ""}:`;
		const selected = await this.pickAuthType(title, options, radius);
		if (selected === undefined) return;
		if (radius !== undefined && selected === radius.label) {
			await this.startProviderLogin(radius.option, () => {
				void this.showLoginAuthTypeSelector();
			});
			return;
		}
		const authType = selected === oauthLabel ? "oauth" : selected === apiKeyLabel ? "api_key" : undefined;
		if (authType === undefined) return;
		if (providers !== undefined) {
			const provider = providers.find((candidate) => candidate.authType === authType);
			if (provider !== undefined) {
				await this.startProviderLogin(provider, () => {
					void this.showLoginAuthTypeSelector(providers);
				});
			}
			return;
		}
		await this.showLoginProviderSelector(authType);
	}

	private async showLoginProviderSelector(
		authType?: WireLoginProvider["authType"],
		initialSearchInput?: string,
	): Promise<void> {
		const all = await this.fetchLoginProviders();
		if (all === undefined) return;
		const providers = authType === undefined ? all : all.filter((provider) => provider.authType === authType);
		if (providers.length === 0) {
			this.ctx.note(
				authType === "oauth"
					? "No account providers available."
					: authType === "api_key"
						? "No API key providers available."
						: "No login providers available.",
			);
			return;
		}
		const picked = await this.pickProvider("login", providers.map(toSelectorProvider), initialSearchInput);
		if (picked === undefined) {
			if (authType !== undefined) await this.showLoginAuthTypeSelector();
			return;
		}
		const provider = providers.find(
			(candidate) => candidate.id === picked.id && candidate.authType === picked.authType,
		);
		if (provider === undefined) return;
		await this.startProviderLogin(provider, () => {
			void this.showLoginProviderSelector(authType, initialSearchInput);
		});
	}

	private async startProviderLogin(provider: WireLoginProvider, onBack?: () => void): Promise<void> {
		if (provider.authType === "api_key" && !provider.hasLogin) {
			await this.showAmbientDialog(provider, onBack);
			return;
		}
		const title = provider.authType === "oauth" ? provider.loginLabel : undefined;
		await this.runLoginDialog(provider, title, onBack);
	}

	private async showAmbientDialog(provider: WireLoginProvider, onBack?: () => void): Promise<void> {
		let closed = false;
		let handle: OverlayHandle | undefined;
		const dialog = new LoginDialogComponent(
			this.ctx.tui,
			provider.id,
			() => {
				if (closed) return;
				closed = true;
				handle?.hide();
				this.ctx.tui.requestRender();
				onBack?.();
			},
			provider.name,
			`${provider.name} setup`,
		);
		dialog.showInfo(`${provider.methodName ?? "Authentication"} is configured outside pi.`, [], true);
		handle = this.ctx.tui.showOverlay(dialog, SELECTOR_OVERLAY);
		this.ctx.tui.requestRender();
	}

	private async runLoginDialog(
		provider: WireLoginProvider,
		titleOverride: string | undefined,
		onBack?: () => void,
	): Promise<void> {
		const loginId = randomUUID();
		let active: ActiveLogin | undefined;
		const dialog = new LoginDialogComponent(
			this.ctx.tui,
			provider.id,
			() => {
				if (active === undefined || active.closed || active.cancelled) return;
				active.cancelled = true;
				this.ctx.cancel(loginId);
			},
			provider.name,
			titleOverride,
		);
		const dialogHandle = this.ctx.tui.showOverlay(dialog, SELECTOR_OVERLAY);
		active = {
			loginId,
			provider,
			dialog,
			dialogHandle,
			cancelled: false,
			closed: false,
		};
		this.active = active;
		this.ctx.tui.requestRender();

		let returnToCaller = false;
		try {
			const result = await this.ctx.call(
				{
					type: "login",
					loginId,
					providerId: provider.id,
					authType: provider.authType,
				},
				{ timeoutMs: LOGIN_TIMEOUT_MS },
			);
			if (!active.closed) {
				for (const notice of result.notices) this.ctx.note(notice.message);
			}
		} catch (error) {
			const message = errorMessage(error);
			if (message === "Login cancelled") {
				returnToCaller = !active.closed;
			} else if (!active.closed) {
				this.ctx.note(message);
			}
		} finally {
			if (this.active === active) {
				this.active = undefined;
				this.clearPromptSelector(active);
				dialogHandle.hide();
				this.ctx.tui.requestRender();
			}
		}
		if (returnToCaller) onBack?.();
	}

	private handlePrompt(record: AuthPromptRecord): void {
		const active = this.active;
		if (active === undefined || active.loginId !== record.loginId) {
			this.ctx.respond(record.loginId, record.promptId, { cancelled: true });
			return;
		}
		active.promptId = record.promptId;
		const prompt = record.prompt;
		if (prompt.type === "select") {
			const labels = prompt.options.map((option) => option.label);
			const selector = new ExtensionSelectorComponent(
				prompt.message,
				labels,
				(selected) => {
					const option = prompt.options.find((candidate) => candidate.label === selected);
					this.clearPromptSelector(active);
					this.answerPrompt(
						active,
						record.promptId,
						option === undefined ? { cancelled: true } : { value: option.id },
					);
				},
				() => {
					this.clearPromptSelector(active);
					this.answerPrompt(active, record.promptId, { cancelled: true });
				},
				active.provider.id === RADIUS_PROVIDER_ID ? { description: RADIUS_LOGIN_INTRO } : undefined,
			);
			active.dialogHandle.setHidden(true);
			active.selector = selector;
			active.selectorHandle = this.ctx.tui.showOverlay(selector, SELECTOR_OVERLAY);
			this.ctx.tui.requestRender();
			return;
		}
		const input =
			prompt.type === "manual_code"
				? active.dialog.showManualInput(prompt.message)
				: active.dialog.showPrompt(prompt.message, prompt.placeholder);
		void input.then(
			(value) => {
				this.answerPrompt(active, record.promptId, { value });
			},
			() => {
				if (active.promptId === record.promptId) active.promptId = undefined;
			},
		);
	}

	private answerPrompt(active: ActiveLogin, promptId: string, response: WireAuthPromptResponse): void {
		if (this.active !== active || active.promptId !== promptId) return;
		active.promptId = undefined;
		this.ctx.respond(active.loginId, promptId, response);
	}

	private handlePromptCancel(loginId: string, promptId: string): void {
		const active = this.active;
		if (active === undefined || active.loginId !== loginId || active.promptId !== promptId) return;
		active.promptId = undefined;
		if (active.selector !== undefined) this.clearPromptSelector(active);
	}

	private clearPromptSelector(active: ActiveLogin): void {
		if (active.selector === undefined && active.selectorHandle === undefined) return;
		active.selector?.dispose();
		active.selector = undefined;
		active.selectorHandle?.hide();
		active.selectorHandle = undefined;
		active.dialogHandle.setHidden(false);
		this.ctx.tui.requestRender();
	}

	private applyEvent(dialog: LoginDialogComponent, event: WireAuthEvent): void {
		switch (event.type) {
			case "auth_url":
				dialog.showAuth(event.url, event.instructions);
				return;
			case "device_code": {
				const info: OAuthDeviceCodeInfo = {
					userCode: event.userCode,
					verificationUri: event.verificationUri,
					...(event.openBrowserOnConfirm !== undefined
						? { openBrowserOnConfirm: event.openBrowserOnConfirm }
						: {}),
					...(event.copyCodeOnConfirm !== undefined ? { copyCodeOnConfirm: event.copyCodeOnConfirm } : {}),
					...(event.intervalSeconds !== undefined ? { intervalSeconds: event.intervalSeconds } : {}),
					...(event.expiresInSeconds !== undefined ? { expiresInSeconds: event.expiresInSeconds } : {}),
				};
				dialog.showDeviceCode(info);
				dialog.showWaiting("Waiting for authentication...");
				return;
			}
			case "info":
				dialog.showInfo(event.message, event.links ?? []);
				return;
			case "progress":
				dialog.showProgress(event.message);
				return;
		}
	}

	private pickAuthType(
		title: string,
		options: string[],
		radius?: { label: string; text: string },
	): Promise<string | undefined> {
		return new Promise((resolve) => {
			let handle: OverlayHandle | undefined;
			let finished = false;
			const close = (selected: string | undefined): void => {
				if (finished) return;
				finished = true;
				selector.dispose();
				handle?.hide();
				this.ctx.tui.requestRender();
				resolve(selected);
			};
			const selector =
				radius === undefined
					? new ExtensionSelectorComponent(
							title,
							options,
							(selected) => close(selected),
							() => close(undefined),
						)
					: createLoginMenuSelector(
							this.ctx.tui,
							title,
							options,
							radius,
							(selected) => close(selected),
							() => close(undefined),
						);
			handle = this.ctx.tui.showOverlay(selector, SELECTOR_OVERLAY);
			this.ctx.tui.requestRender();
		});
	}

	private pickProvider(
		mode: "login" | "logout",
		providers: AuthSelectorProvider[],
		initialSearchInput?: string,
	): Promise<{ id: string; authType: AuthSelectorProvider["authType"] } | undefined> {
		return new Promise((resolve) => {
			let handle: OverlayHandle | undefined;
			let finished = false;
			const close = (selected: { id: string; authType: AuthSelectorProvider["authType"] } | undefined): void => {
				if (finished) return;
				finished = true;
				selector.dispose();
				handle?.hide();
				this.ctx.tui.requestRender();
				resolve(selected);
			};
			const selector = new OAuthSelectorComponent(
				mode,
				providers,
				(id, authType) => close({ id, authType }),
				() => close(undefined),
				initialSearchInput,
				this.ctx.tui,
			);
			handle = this.ctx.tui.showOverlay(selector, SELECTOR_OVERLAY);
			this.ctx.tui.requestRender();
		});
	}
}

function toSelectorProvider(provider: WireLoginProvider): AuthSelectorProvider {
	return {
		id: provider.id,
		name: provider.name,
		authType: provider.authType,
		...(provider.methodName !== undefined ? { methodName: provider.methodName } : {}),
		...(provider.status !== undefined ? { status: provider.status } : {}),
		...(provider.subscription !== undefined ? { subscription: provider.subscription } : {}),
	};
}

function toLogoutSelectorProvider(provider: WireLogoutProvider): AuthSelectorProvider {
	return {
		id: provider.id,
		name: provider.name,
		authType: provider.authType,
		status: { kind: "configured", type: provider.authType, source: "stored credential" },
		...(provider.subscription !== undefined ? { subscription: provider.subscription } : {}),
	};
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
