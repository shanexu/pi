/**
 * The server half of provider login and logout: builds the selector options, runs the model runtime's
 * auth interaction over protocol records, and reports completion notices after selecting the default model.
 */
import type { AuthEvent, AuthPrompt, AuthType, Model } from "@earendil-works/pi-ai";
import type {
	ServerRecordDraft,
	WireAuthEvent,
	WireAuthNotice,
	WireAuthPrompt,
	WireAuthPromptResponse,
	WireAuthResult,
	WireAuthType,
	WireLoginProvider,
	WireLogoutProvider,
} from "@earendil-works/pi-protocol";
import { APP_NAME, getAuthPath } from "../../config.ts";
import type { AgentSession } from "../../core/agent-session.ts";
import { defaultModelPerProvider } from "../../core/model-resolver.ts";
import { CredentialSynchronizationError } from "../../core/model-runtime.ts";
import { compareProviders } from "../../core/preferred-providers.ts";

/** One pending login prompt emitted over the wire, waiting for an auth_response record. */
interface PendingPrompt {
	resolve(value: string): void;
	cancel(): void;
}

interface PendingLogin {
	loginId: string;
	controller: AbortController;
	prompts: Map<string, PendingPrompt>;
}

export interface ServerAuthOptions {
	emit(record: ServerRecordDraft): void;
}

export class ServerAuth {
	private readonly emit: ServerAuthOptions["emit"];
	private readonly pendingLogins = new Map<string, PendingLogin>();
	private promptCounter = 0;

	constructor(options: ServerAuthOptions) {
		this.emit = options.emit;
	}

	/** Provider options the login selector reads for this session. */
	loginProviders(session: AgentSession): WireLoginProvider[] {
		const providers: WireLoginProvider[] = [];
		for (const provider of session.modelRuntime.getProviders()) {
			const authStatus = session.modelRuntime.getProviderAuthStatus(provider.id);
			let status: WireLoginProvider["status"];
			if (authStatus.configured) {
				const type = session.modelRuntime.isUsingOAuth(provider.id) ? "oauth" : "api_key";
				status = { kind: "configured", type, source: authStatus.label ?? authStatus.source };
			} else if (authStatus.source === "stored") {
				status = { kind: "unresolved" };
			}
			const oauth = provider.auth.oauth;
			const apiKey = provider.auth.apiKey;
			const subscription = oauth?.isSubscription === true;
			if (oauth) {
				providers.push({
					id: provider.id,
					name: provider.name,
					authType: "oauth",
					methodName: oauth.name,
					...(oauth.loginLabel !== undefined ? { loginLabel: oauth.loginLabel } : {}),
					...(oauth.signedInLabel !== undefined ? { signedInLabel: oauth.signedInLabel } : {}),
					subscription,
					...(status !== undefined ? { status } : {}),
					hasLogin: true,
				});
			}
			if (apiKey) {
				providers.push({
					id: provider.id,
					name: provider.name,
					authType: "api_key",
					methodName: apiKey.name,
					subscription,
					...(status !== undefined ? { status } : {}),
					hasLogin: apiKey.login !== undefined,
				});
			}
		}
		// The sort is stable, so a provider's account option stays above its API key option.
		return providers.sort(compareProviders);
	}

	/** Stored credentials the logout selector reads, one entry per saved credential. */
	async logoutProviders(session: AgentSession): Promise<WireLogoutProvider[]> {
		const credentials = await session.modelRuntime.listCredentials({ signal: AbortSignal.timeout(15_000) });
		return credentials
			.map(({ providerId, type }): WireLogoutProvider => {
				const provider = session.modelRuntime.getProvider(providerId);
				return {
					id: providerId,
					name: provider?.name ?? providerId,
					authType: type,
					subscription: provider?.auth.oauth?.isSubscription === true,
				};
			})
			.sort(compareProviders);
	}

	/** Runs one login, forwarding prompts and events, then completes model selection and refreshes its catalog. */
	async login(
		session: AgentSession,
		loginId: string,
		providerId: string,
		authType: WireAuthType,
	): Promise<WireAuthResult> {
		if (this.pendingLogins.has(loginId)) {
			throw new Error(`Login ${loginId} is already running`);
		}
		const option = this.loginProviders(session).find(
			(provider) => provider.id === providerId && provider.authType === authType,
		);
		if (!option) {
			throw new Error(`No ${authType} login is available for provider "${providerId}"`);
		}
		if (!option.hasLogin) {
			throw new Error(`${option.methodName ?? "Authentication"} is configured outside ${APP_NAME}.`);
		}
		const pending: PendingLogin = { loginId, controller: new AbortController(), prompts: new Map() };
		this.pendingLogins.set(loginId, pending);
		const previousModel = session.model;
		try {
			await session.modelRuntime.login(
				providerId,
				authType,
				{
					signal: pending.controller.signal,
					prompt: (prompt) => this.ask(pending, prompt),
					notify: (event) => this.emit({ type: "auth_event", loginId, event: toWireEvent(event) }),
				},
				{ getDeviceId: () => session.settingsManager.getOrCreateDeviceId() },
			);
		} catch (error: unknown) {
			const message = apiKeyName(error);
			const action =
				authType === "oauth"
					? (option.signedInLabel ?? `Logged in to ${option.name}`)
					: `Saved API key for ${option.name}`;
			if (error instanceof CredentialSynchronizationError) {
				throw new Error(`${action}, but local model state could not be synchronized: ${message}`);
			}
			if (pending.controller.signal.aborted || message === "Login cancelled") {
				throw new Error("Login cancelled");
			}
			throw new Error(
				authType === "oauth"
					? `Failed to login to ${option.name}: ${message}`
					: `Failed to save API key for ${option.name}: ${message}`,
			);
		} finally {
			for (const prompt of pending.prompts.values()) prompt.cancel();
			pending.prompts.clear();
			this.pendingLogins.delete(loginId);
		}
		const completion = await completeProviderAuthentication(
			session,
			providerId,
			option.name,
			authType,
			previousModel,
		);
		if (completion.followUp) {
			void completion.followUp.then((notices) => {
				for (const notice of notices) this.emit({ type: "auth_notice", loginId, notice });
			});
		}
		return { notices: completion.notices };
	}

	/** Removes one stored credential and reports the outcome message. */
	async logout(session: AgentSession, providerId: string, authType: WireAuthType): Promise<WireAuthResult> {
		const option = await this.logoutProviders(session).then((providers) =>
			providers.find((provider) => provider.id === providerId),
		);
		const name = option?.name ?? session.modelRuntime.getProvider(providerId)?.name ?? providerId;
		try {
			await session.modelRuntime.logout(providerId, { signal: AbortSignal.timeout(15_000) });
		} catch (error: unknown) {
			const message = apiKeyName(error);
			if (error instanceof CredentialSynchronizationError) {
				throw new Error(
					`Credentials removed for ${name}, but local model state could not be synchronized: ${message}`,
				);
			}
			throw new Error(`Logout failed: ${message}`);
		}
		return {
			notices: [
				{
					level: "status",
					message:
						authType === "oauth"
							? `Logged out of ${name}`
							: `Removed stored API key for ${name}. Environment variables and models.json config are unchanged.`,
				},
			],
		};
	}

	/** Resolves one prompt with the client's answer, or cancels the whole login when the client cancels. */
	respond(loginId: string, promptId: string, response: WireAuthPromptResponse): void {
		const pending = this.pendingLogins.get(loginId);
		if (!pending) return;
		const prompt = pending.prompts.get(promptId);
		if (!prompt) return;
		if ("value" in response) {
			prompt.resolve(response.value);
		} else {
			prompt.cancel();
			pending.controller.abort();
		}
	}

	/** Aborts one login; its command answers with the cancellation error. */
	cancel(loginId: string): void {
		const pending = this.pendingLogins.get(loginId);
		if (!pending) return;
		pending.controller.abort();
		for (const prompt of pending.prompts.values()) prompt.cancel();
	}

	/** Aborts every login, such as when the attached client leaves. */
	cancelAll(): void {
		for (const loginId of [...this.pendingLogins.keys()]) this.cancel(loginId);
	}

	private ask(pending: PendingLogin, prompt: AuthPrompt): Promise<string> {
		if (pending.controller.signal.aborted) return Promise.reject(new Error("Login cancelled"));
		const promptId = `p${++this.promptCounter}`;
		return new Promise<string>((resolve, reject) => {
			const combined = prompt.signal
				? AbortSignal.any([pending.controller.signal, prompt.signal])
				: pending.controller.signal;
			let settled = false;
			const cleanup = (): void => {
				combined.removeEventListener("abort", onAbort);
				pending.prompts.delete(promptId);
			};
			const finish = (result: { resolve: string } | { reject: Error }): void => {
				if (settled) return;
				settled = true;
				cleanup();
				if ("resolve" in result) resolve(result.resolve);
				else reject(result.reject);
			};
			const onAbort = (): void => {
				this.emit({ type: "auth_prompt_cancel", loginId: pending.loginId, promptId });
				finish({ reject: new Error("Login cancelled") });
			};
			if (combined.aborted) {
				onAbort();
				return;
			}
			combined.addEventListener("abort", onAbort, { once: true });
			pending.prompts.set(promptId, {
				resolve: (value) => finish({ resolve: value }),
				cancel: () => finish({ reject: new Error("Login cancelled") }),
			});
			this.emit({ type: "auth_prompt", loginId: pending.loginId, promptId, prompt: toWirePrompt(prompt) });
		});
	}
}

interface AuthenticationCompletion {
	notices: WireAuthNotice[];
	followUp?: Promise<WireAuthNotice[]>;
}

/** Selects the provider's default model after login and starts its catalog refresh. */
async function completeProviderAuthentication(
	session: AgentSession,
	providerId: string,
	providerName: string,
	authType: AuthType,
	previousModel: Model<any> | undefined,
): Promise<AuthenticationCompletion> {
	const actionLabel =
		authType === "oauth"
			? (session.modelRuntime.getProvider(providerId)?.auth.oauth?.signedInLabel ?? `Logged in to ${providerName}`)
			: `Saved API key for ${providerName}`;
	const isLlamaCpp = providerId === "llama.cpp";
	const deferSelection =
		isUnknownModel(previousModel) &&
		(isLlamaCpp ||
			(hasDefaultModelProvider(providerId) &&
				!session.modelRuntime
					.getAvailableSnapshot()
					.some((model) => model.provider === providerId && model.id === defaultModelPerProvider[providerId])));
	const finishAuthentication = async (): Promise<WireAuthNotice[]> => {
		let selectedModel: Model<any> | undefined;
		let selectionStatus: string | undefined;
		let selectionError: string | undefined;
		if (isUnknownModel(previousModel)) {
			const providerModels = session.modelRuntime
				.getAvailableSnapshot()
				.filter((model) => model.provider === providerId);
			if (isLlamaCpp) {
				const guidance = llamaCppPostLoginGuidance(actionLabel, providerModels.length);
				selectionStatus = guidance.status;
				selectionError = guidance.error;
			} else if (!hasDefaultModelProvider(providerId)) {
				selectionError = `${actionLabel}, but no default model is configured for provider "${providerId}". Use /model to select a model.`;
			} else if (providerModels.length === 0) {
				selectionError = `${actionLabel}, but no models are available for that provider. Use /model to select a model.`;
			} else {
				const defaultModelId = defaultModelPerProvider[providerId];
				selectedModel =
					providerModels.find((model) => model.id === defaultModelId) ??
					(providerId === "radius" ? providerModels[0] : undefined);
				if (!selectedModel) {
					selectionError = `${actionLabel}, but its default model "${defaultModelId}" is not available. Use /model to select a model.`;
				} else {
					try {
						await session.setModel(selectedModel, { persist: true });
					} catch (error: unknown) {
						selectedModel = undefined;
						selectionError = `${actionLabel}, but selecting its default model failed: ${apiKeyName(error)}. Use /model to select a model.`;
					}
				}
			}
		}
		if (selectedModel) {
			return [
				{
					level: "status",
					message: `${actionLabel}. Selected ${selectedModel.id}. Credentials saved to ${getAuthPath()}`,
				},
			];
		}
		if (selectionStatus) {
			return [{ level: "status", message: `${selectionStatus} Credentials saved to ${getAuthPath()}` }];
		}
		const notices: WireAuthNotice[] = [
			{ level: "status", message: `${actionLabel}. Credentials saved to ${getAuthPath()}` },
		];
		if (selectionError) notices.push({ level: "error", message: selectionError });
		return notices;
	};

	const initialNotices = deferSelection
		? [
				{
					level: "status" as const,
					message: `${actionLabel}. Credentials saved to ${getAuthPath()}. Refreshing model catalog…`,
				},
			]
		: await finishAuthentication();
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 15_000);
	const followUp = session.modelRuntime
		.refresh({ providers: [providerId], signal: controller.signal })
		.then(async (result) => {
			const notices: WireAuthNotice[] = [];
			if (result.aborted) {
				notices.push({
					level: "warning",
					message: `${actionLabel}, but its model catalog refresh timed out; using cached models.`,
				});
			} else if (result.errors.size > 0) {
				notices.push({
					level: "warning",
					message: `${actionLabel}, but its model catalog could not be refreshed; using cached models.`,
				});
			}
			// Do not replace a model or session selected while the refresh was running.
			if (deferSelection && session.model === previousModel) {
				notices.push(...(await finishAuthentication()));
			}
			return notices;
		})
		.catch((error: unknown): WireAuthNotice[] => [
			{
				level: "warning",
				message: `${actionLabel}, but its model catalog could not be refreshed: ${apiKeyName(error)}`,
			},
		])
		.finally(() => clearTimeout(timeout));
	return { notices: initialNotices, followUp };
}

function isUnknownModel(model: Model<any> | undefined): boolean {
	return !!model && model.provider === "unknown" && model.id === "unknown" && model.api === "unknown";
}

function hasDefaultModelProvider(providerId: string): providerId is keyof typeof defaultModelPerProvider {
	return providerId in defaultModelPerProvider;
}

function llamaCppPostLoginGuidance(
	actionLabel: string,
	availableModelCount: number,
): { status?: string; error?: string } {
	return availableModelCount === 0
		? {
				error: `${actionLabel}. No llama.cpp models are available. Use /llama to download or load a model, then /model to select it.`,
			}
		: {
				status: `${actionLabel}. Use /model to select a llama.cpp model.`,
			};
}

function apiKeyName(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function toWirePrompt(prompt: AuthPrompt): WireAuthPrompt {
	if (prompt.type === "select") {
		return {
			type: "select",
			message: prompt.message,
			options: prompt.options.map((option) => ({
				id: option.id,
				label: option.label,
				...(option.description !== undefined ? { description: option.description } : {}),
			})),
		};
	}
	return {
		type: prompt.type,
		message: prompt.message,
		...(prompt.placeholder !== undefined ? { placeholder: prompt.placeholder } : {}),
	};
}

function toWireEvent(event: AuthEvent): WireAuthEvent {
	switch (event.type) {
		case "info":
			return {
				type: "info",
				message: event.message,
				...(event.links !== undefined
					? {
							links: event.links.map((link) => ({
								url: link.url,
								...(link.label !== undefined ? { label: link.label } : {}),
							})),
						}
					: {}),
			};
		case "auth_url":
			return {
				type: "auth_url",
				url: event.url,
				...(event.instructions !== undefined ? { instructions: event.instructions } : {}),
			};
		case "device_code":
			return {
				type: "device_code",
				userCode: event.userCode,
				verificationUri: event.verificationUri,
				...(event.openBrowserOnConfirm !== undefined ? { openBrowserOnConfirm: event.openBrowserOnConfirm } : {}),
				...(event.copyCodeOnConfirm !== undefined ? { copyCodeOnConfirm: event.copyCodeOnConfirm } : {}),
				...(event.intervalSeconds !== undefined ? { intervalSeconds: event.intervalSeconds } : {}),
				...(event.expiresInSeconds !== undefined ? { expiresInSeconds: event.expiresInSeconds } : {}),
			};
		case "progress":
			return { type: "progress", message: event.message };
	}
}
