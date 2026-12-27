import { rmSync } from 'node:fs';
import type {
	Api,
	ClassifierModel,
	ClassifierResult,
	Credential,
	Model,
	Provider,
	TranscriptContext,
} from '@earendil-works/pi-ai';
import {
	anthropicMessagesApi,
	createProvider,
	getClassifierApiProvider,
	googleGenerativeAIApi,
	lazyStream,
	openAICompletionsApi,
	openAIResponsesApi,
} from '@earendil-works/pi-ai/compat';
import {
	type Config,
	type Connection,
	configure,
	files,
	fingerprint,
	readFile,
	rootUrl,
	writeFile,
} from './config.ts';
import { type CodexWarning, type Discovery, discover, RejectedCredential } from './discovery.ts';
import { type ActiveCatalog, catalogModels } from './models.ts';
import { type Protocol, type Snapshot, snapshotSchema } from './schema.ts';

export interface State {
	config: Config;
	root?: string;
	snapshot?: ActiveCatalog;
	error?: string;
	warning?: Discovery['warning'];
	codexWarning?: CodexWarning;
	offline: boolean;
	setAutoUpdate(enabled: boolean): void;
	setProtocol(value: Protocol | null, refresh: () => Promise<boolean>): Promise<void>;
}

function classifyFailure(
	model: ClassifierModel<Api>,
	error: unknown,
	aborted: boolean,
): ClassifierResult {
	return {
		api: model.api,
		provider: model.provider,
		model: model.id,
		answers: {},
		stopReason: aborted ? 'aborted' : 'error',
		errorMessage: error instanceof Error ? error.message : String(error),
		timestamp: Date.now(),
	};
}

function checkInput(model: Model<Api>, context: TranscriptContext) {
	for (const message of context.messages) {
		if (message.role !== 'user' && message.role !== 'toolResult') continue;
		const blocks = message.content;
		if (typeof blocks === 'string') {
			if (!model.input.includes('text')) throw new Error(`${model.id} does not accept text`);
			continue;
		}
		for (const part of blocks) {
			if (!model.input.includes(part.type))
				throw new Error(`${model.id} does not accept ${part.type} input`);
		}
	}
}

export function createCpa(directory: string, env: NodeJS.ProcessEnv) {
	const paths = files(directory);
	const config = configure(paths.load());
	let pendingProtocol: Protocol | null | undefined;
	let recent: Pick<Discovery, 'pendingLists'> | undefined;
	const state: State = {
		config,
		offline: /^(1|yes|true)$/i.test(env.PI_OFFLINE ?? ''),
		setAutoUpdate(enabled) {
			paths.update({ autoUpdatePiDev: enabled });
			config.autoUpdatePiDev = enabled;
			recent = undefined;
		},
		async setProtocol(value, refresh) {
			if (value === config.defaultProtocol) return;
			if (!state.snapshot && (!state.root || state.offline)) {
				paths.update({ defaultProtocol: value });
				config.defaultProtocol = value;
				return;
			}
			// Keep the active catalog valid until Pi publishes the replacement.
			pendingProtocol = value;
			try {
				if ((await refresh()) && config.defaultProtocol !== value)
					throw new Error('Protocol change interrupted. Try again.');
			} finally {
				pendingProtocol = undefined;
			}
		},
	};
	const login = `/login ${config.providerId}`;
	const keyName = `${config.providerName} API key`;

	function connection(credential?: Credential): Connection | undefined {
		if (credential) {
			if (credential.type !== 'api_key' || !credential.key || !config.baseUrl) return;
			return { root: config.baseUrl, key: credential.key };
		}
		if (env.CPA_API_KEY && env.CPA_BASE_URL)
			return { root: rootUrl(env.CPA_BASE_URL), key: env.CPA_API_KEY };
	}

	function install(root?: string, snapshot?: Snapshot) {
		recent = undefined;
		state.root = root;
		if (root && snapshot) {
			const { models, ...metadata } = snapshot;
			state.snapshot = { ...metadata, ...catalogModels(models, config.providerId, root) };
		} else {
			state.snapshot = undefined;
		}
		state.error = undefined;
		state.warning = undefined;
		state.codexWarning = undefined;
	}

	function restore(current: Connection) {
		const id = fingerprint(config, current);
		if (state.snapshot?.fingerprint === id) return;
		const previousError = state.root === current.root ? state.error : undefined;
		install(current.root);
		try {
			const snapshot = readFile(paths.snapshot, snapshotSchema);
			if (snapshot?.fingerprint !== id) {
				state.error = previousError;
				return;
			}
			install(current.root, snapshot);
		} catch (error) {
			state.error = `${error instanceof Error ? error.message : String(error)} Run /cpa refresh.`;
		}
	}

	function save(result: Discovery, root: string, protocol = config.defaultProtocol) {
		if (result.catalog) writeFile(paths.catalog, result.catalog);
		writeFile(paths.snapshot, result.snapshot);
		if (protocol !== config.defaultProtocol) {
			paths.update({ defaultProtocol: protocol });
			config.defaultProtocol = protocol;
		}
		install(root, result.snapshot);
		recent = { pendingLists: result.pendingLists };
		state.warning = result.warning;
		state.codexWarning = result.codexWarning;
	}

	// openai-decisions is registered synchronously by Pi's compat entry. A missing registration
	// must fail loudly here rather than silently produce a provider without classification.
	const openAIDecisions = getClassifierApiProvider('openai-decisions');
	if (!openAIDecisions) throw new Error('Pi did not register the openai-decisions classifier API.');
	const delegate = createProvider<Api>({
		id: config.providerId,
		name: config.providerName,
		models: [],
		auth: {
			apiKey: {
				name: keyName,
				async login(interaction) {
					const saved = config.baseUrl;
					const prompt = `Enter ${config.providerName} root URL`;
					const address = await interaction.prompt({
						type: 'text',
						message: saved ? `${prompt} (press Enter to keep ${saved})` : prompt,
						placeholder: saved ? undefined : 'http://localhost:8317',
					});
					const root = rootUrl(address.trim() || saved || '');
					const input = await interaction.prompt({ type: 'secret', message: `Enter ${keyName}` });
					const key = input.trim();
					if (!key) throw new Error(`${keyName} is required`);
					interaction.signal.throwIfAborted();
					paths.update({ baseUrl: root });
					config.baseUrl = root;
					recent = undefined;
					state.error = undefined;
					return { type: 'api_key', key };
				},
				async resolve({ credential }) {
					const current = connection(credential);
					if (!current) return;
					return {
						auth: { apiKey: current.key },
						env: { CPA_BASE_URL: current.root },
						source: credential ? 'Pi login' : 'CPA_API_KEY',
					};
				},
			},
		},
		api: {
			'openai-responses': openAIResponsesApi(),
			'openai-completions': openAICompletionsApi(),
			'anthropic-messages': anthropicMessagesApi(),
			'google-generative-ai': googleGenerativeAIApi(),
		},
		classifiers: { 'openai-decisions': openAIDecisions },
	});
	// createProvider defines this for a non-empty classifiers map; check once instead of asserting per call.
	const classifyDelegate = delegate.classify;
	if (!classifyDelegate) throw new Error('Pi did not provide classifier dispatch.');

	function send(
		requested: Model<Api>,
		context: TranscriptContext,
		key: string | undefined,
		run: (model: Model<Api>) => ReturnType<Provider['stream']>,
	) {
		try {
			const model = state.snapshot?.models.find((m) => m.id === requested.id);
			if (!model || requested.provider !== config.providerId)
				throw new Error(`${requested.id} is not in the current CPA catalog. Run /cpa refresh.`);
			if (
				!key ||
				!state.root ||
				state.snapshot?.fingerprint !== fingerprint(config, { root: state.root, key })
			)
				throw new Error(`CPA credentials changed. Run ${login}.`);
			checkInput(model, context);
			return run(model);
		} catch (error) {
			return lazyStream(requested, async () => {
				throw error;
			});
		}
	}

	const getModels = () => state.snapshot?.models ?? [];
	const getAllModels = () => state.snapshot?.allModels ?? [];
	const provider: Provider = {
		...delegate,
		getModels,
		getAllModels,
		async refreshModels(ctx) {
			if (!ctx.allowNetwork) {
				await ctx.publish({
					update() {
						const current = connection(ctx.credential);
						if (current) return restore(current);
						install();
						if (ctx.credential) state.error = `Missing CPA address or API key. Run ${login}.`;
					},
				});
				return;
			}
			if (state.offline) return;
			// Pi supplies the resolved credential, including our provider-scoped env.
			const credential = ctx.credential?.type === 'api_key' ? ctx.credential : undefined;
			const key = credential?.key;
			const root = credential?.env?.CPA_BASE_URL;
			if (!key || !root) throw new Error(`Run ${login} to connect CPA.`);
			const current = { root, key };
			let lists: Discovery['pendingLists'];
			if (
				!ctx.force &&
				recent &&
				state.snapshot &&
				Date.now() - state.snapshot.syncedAt < 30_000 &&
				state.snapshot.fingerprint === fingerprint(config, current)
			) {
				if (!recent.pendingLists) return;
				lists = recent.pendingLists;
			}
			try {
				// Background sync must not apply an in-progress choice from the settings menu.
				const protocol = ctx.force ? pendingProtocol : undefined;
				const settings = protocol === undefined ? config : { ...config, defaultProtocol: protocol };
				const mode = ctx.force ? 'manual' : 'auto';
				const result = await discover(
					settings,
					current,
					paths.catalog,
					protocol === undefined ? mode : 'cached',
					ctx.signal,
					lists,
				);
				await ctx.publish({ update: () => save(result, root, settings.defaultProtocol) });
			} catch (error) {
				if (ctx.signal.aborted) throw error;
				await ctx.publish({
					update() {
						if (!(error instanceof RejectedCredential)) {
							recent = undefined;
							state.codexWarning = undefined;
							state.error = error instanceof Error ? error.message : String(error);
							return;
						}
						install(root);
						state.error = `${error.message}. Check the key with ${login} or retry /cpa refresh.`;
						try {
							const stored = readFile(paths.snapshot, snapshotSchema);
							if (stored?.fingerprint === fingerprint(config, current))
								rmSync(paths.snapshot, { force: true });
						} catch (cacheError) {
							const reason = cacheError instanceof Error ? cacheError.message : String(cacheError);
							state.error += `\nCache error: ${reason}`;
							throw new AggregateError([error, cacheError], state.error);
						}
					},
				});
				throw error;
			}
		},
		stream(model, context, options) {
			return send(model, context, options?.apiKey, (live) =>
				delegate.stream(live, context, options),
			);
		},
		streamSimple(model, context, options) {
			return send(model, context, options?.apiKey, (live) =>
				delegate.streamSimple(live, context, options),
			);
		},
		async classify(model, context, options) {
			try {
				const live = state.snapshot?.classifiers.find((entry) => entry.id === model.id);
				if (!live || model.api !== 'openai-decisions' || model.provider !== config.providerId)
					throw new Error(
						`${model.id} is not in the current CPA classifier catalog. Run /cpa refresh.`,
					);
				if (
					!options?.apiKey ||
					!state.root ||
					state.snapshot?.fingerprint !==
						fingerprint(config, { root: state.root, key: options.apiKey })
				)
					throw new Error(`CPA credentials changed. Run ${login}.`);
				// Keep Pi's classifierModelOverrides while retaining snapshot-owned identity and routing.
				const effective: ClassifierModel<'openai-decisions'> = {
					...live,
					name: model.name,
					input: model.input,
					inputLimits: model.inputLimits,
					cost: model.cost,
					headers: model.headers,
					contextWindow: model.contextWindow,
				};
				// Await so rejections are also normalized for direct provider callers.
				return await classifyDelegate(effective, context, options);
			} catch (error) {
				return classifyFailure(model, error, options?.signal?.aborted ?? false);
			}
		},
	};

	async function bootstrap() {
		const current = connection();
		if (!current || state.offline) return;
		restore(current);
		if (!state.snapshot) {
			try {
				save(await discover(config, current, paths.catalog, 'cached'), current.root);
			} catch (error) {
				state.error = error instanceof Error ? error.message : String(error);
			}
		}
	}
	return { provider, state, bootstrap };
}
