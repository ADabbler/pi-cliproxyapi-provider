import { type Static, Type as T, type TSchema } from 'typebox';
import { Value } from 'typebox/value';

export const protocols = [
	'openai-completions',
	'openai-responses',
	'anthropic-messages',
	'google-generative-ai',
] as const;
export type Protocol = (typeof protocols)[number];
export const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const protocol = T.Enum(protocols);
const label = T.String({ minLength: 1, pattern: '^[^\\x00-\\x1f\\x7f]+$' });
const positive = T.Integer({ minimum: 1 });
const rate = T.Number({ minimum: 0 });
const rates = { input: rate, output: rate, cacheRead: rate, cacheWrite: rate };
const strict = { additionalProperties: false };
const cost = T.Object(
	{
		...rates,
		imageOutput: T.Optional(rate),
		tiers: T.Optional(T.Array(T.Object({ ...rates, inputTokensAbove: rate }, strict))),
	},
	strict,
);
const thinkingLevelMap = T.Object(
	Object.fromEntries(levels.map((key) => [key, T.Optional(T.Union([label, T.Null()]))])),
	strict,
);
const input = T.Array(T.Union([T.Literal('text'), T.Literal('image')]), {
	minItems: 1,
	uniqueItems: true,
});
const fields = {
	input,
	contextWindow: positive,
	maxTokens: positive,
	reasoning: T.Boolean(),
	thinkingLevelMap: T.Optional(thinkingLevelMap),
	cost,
};
const referenceId = T.Refine(
	label,
	(value) => /^[^/]+\/.+$/.test(value),
	() => 'must use provider/model-id',
);
const override = T.Partial(
	T.Object({
		...fields,
		enabled: T.Boolean(),
		api: protocol,
		reference: referenceId,
	}),
	strict,
);
const classifierOverride = T.Partial(
	T.Object({
		enabled: T.Boolean(),
		input,
		contextWindow: positive,
		cost,
		reference: referenceId,
	}),
	strict,
);
export const configSchema = T.Partial(
	T.Object({
		providerId: T.String({ pattern: '^[a-zA-Z0-9][a-zA-Z0-9._-]*$' }),
		providerName: label,
		baseUrl: label,
		defaultProtocol: T.Union([protocol, T.Null()]),
		autoUpdatePiDev: T.Boolean(),
		models: T.Record(label, override, strict),
		classifierModels: T.Record(label, classifierOverride, strict),
	}),
	strict,
);
export type ConfigFile = Static<typeof configSchema>;
export type Override = Static<typeof override>;
export type ClassifierOverride = Static<typeof classifierOverride>;

const strings = T.Array(label);
const museRow = T.Object({
	id: label,
	owned_by: T.Optional(label),
	metadata: T.Object({
		'muse-code': T.Object({
			name: T.Optional(label),
			family: T.Optional(T.String()),
			reasoning: T.Optional(T.Boolean()),
			limit: T.Optional(T.Partial(T.Object({ context: T.Integer(), output: T.Integer() }))),
			modalities: T.Optional(T.Partial(T.Object({ input: strings, output: strings }))),
			variants: T.Optional(T.Record(label, T.Unknown(), strict)),
		}),
	}),
});
export const museSchema = T.Object({ data: T.Array(museRow) });
export type Muse = Static<typeof museRow>;
const codexRow = T.Object({
	slug: label,
	supports_openai_grammar_tools: T.Optional(T.Boolean()),
	supports_search_tool: T.Optional(T.Boolean()),
	supports_reasoning_effort_updates: T.Optional(T.Boolean()),
	supports_decisions: T.Optional(T.Boolean()),
	context_window: T.Optional(T.Integer()),
	max_tokens: T.Optional(T.Integer()),
	input_modalities: T.Optional(strings),
	supported_reasoning_levels: T.Optional(T.Array(T.Object({ effort: label }))),
});
export const codexSchema = T.Object({ models: T.Array(codexRow) });
export type Codex = Static<typeof codexRow>;

export const googleCompat = {
	thinkingConfig: T.Enum(['level', 'budget'] as const),
	requiresToolCallId: T.Boolean(),
	supportsStrictMode: T.Boolean(),
};
export const anthropicCompat = {
	forceAdaptiveThinking: T.Boolean(),
	supportsTemperature: T.Boolean(),
	supportsMidConvoEffort: T.Boolean(),
	supportsMidConvoSystemMessages: T.Boolean(),
	supportsMidConvoToolChanges: T.Boolean(),
	supportsStrictTools: T.Boolean(),
};
const compat = T.Partial(
	T.Object({
		...googleCompat,
		...anthropicCompat,
		supportsOpenAIGrammarTools: T.Boolean(),
		supportsToolSearch: T.Boolean(),
	}),
	strict,
);
const descriptor = { id: label, name: T.Optional(label) };
const model = T.Object(
	{
		...descriptor,
		// Optional chat marker keeps CatalogEntry a discriminated union with the classifier entry.
		type: T.Optional(T.Literal('chat')),
		api: protocol,
		...fields,
		cost: T.Optional(cost),
		compat: T.Optional(compat),
	},
	strict,
);
export type StoredModel = Static<typeof model>;
const storedClassifier = T.Object(
	{
		...descriptor,
		type: T.Literal('classifier'),
		api: T.Literal('openai-decisions'),
		input,
		contextWindow: positive,
		cost: T.Optional(cost),
	},
	strict,
);
export type StoredClassifier = Static<typeof storedClassifier>;
const excluded = T.Object(
	{ ...descriptor, type: T.Optional(T.Literal('classifier')), reason: label },
	strict,
);
const catalogEntry = T.Union([model, storedClassifier, excluded]);
export const snapshotSchema = T.Object(
	{
		fingerprint: T.String({ pattern: '^[0-9a-f]{64}$' }),
		syncedAt: positive,
		models: T.Refine(
			T.Array(catalogEntry),
			(entries) =>
				new Set(entries.map((entry) => `${entry.type ?? 'chat'}\0${entry.id}`)).size ===
				entries.length,
			() => 'contains duplicate model IDs per type',
		),
	},
	strict,
);
export type Snapshot = Static<typeof snapshotSchema>;
export type CatalogEntry = Snapshot['models'][number];

const reference = T.Object({
	type: T.Optional(T.Literal('chat')),
	id: label,
	name: label,
	api: label,
	...fields,
	compat: T.Optional(T.Partial(T.Object({ ...googleCompat, ...anthropicCompat }))),
});
export type ChatReference = Static<typeof reference>;
const classifierReference = T.Object({
	type: T.Literal('classifier'),
	...descriptor,
	api: T.Optional(label),
	input,
	contextWindow: positive,
	cost: T.Optional(cost),
});
const catalogSchema = T.Record(label, T.Array(T.Union([reference, classifierReference])), strict);
const publicRow = T.Object({ type: T.Optional(label) });
const publicRows = T.Record(label, T.Array(publicRow), strict);

export function modelCatalog(value: unknown): { data: PublicCache['data']; skipped: number } {
	const groups = parse(publicRows, value, 'pi.dev');
	let skipped = 0;
	let kept = 0;
	const data: PublicCache['data'] = {};
	for (const [provider, rows] of Object.entries(groups)) {
		const valid: PublicCache['data'][string] = [];
		for (const row of rows) {
			// Image and other non-chat types are irrelevant here and not counted as skipped.
			if (row.type !== undefined && row.type !== 'chat' && row.type !== 'classifier') continue;
			if (Value.Check(row.type === 'classifier' ? classifierReference : reference, row)) {
				valid.push(row);
			} else {
				skipped++;
			}
		}
		data[provider] = valid;
		kept += valid.length;
	}
	// A schema change must not replace a usable cache with an empty catalog.
	if (skipped && !kept)
		throw new Error(`No valid chat or classifier entries in pi.dev (${skipped} skipped)`);
	return { data, skipped };
}

export const publicCacheFormat = 1;
export const publicCacheSchema = T.Object(
	{
		version: label,
		format: T.Optional(positive),
		checkedAt: positive,
		etag: T.Optional(label),
		data: catalogSchema,
	},
	strict,
);
export type PublicCache = Static<typeof publicCacheSchema>;

export function parse<S extends TSchema>(schema: S, value: unknown, source: string): Static<S> {
	if (!Value.Check(schema, value)) {
		const [error] = Value.Errors(schema, value);
		if (!error) throw new Error(`Invalid ${source}`);
		throw new Error(`${source}${error.instancePath} ${error.message}`);
	}
	return value as Static<S>;
}
