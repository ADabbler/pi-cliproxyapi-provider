import type {
	ClassifierModel,
	Model,
	ModelInputModality,
	ThinkingLevelMap,
} from '@earendil-works/pi-ai';
import { type Config, endpoint } from './config.ts';
import type { ClassifierLookup, Lookup, Match } from './references.ts';
import {
	anthropicCompat,
	type CatalogEntry,
	type ClassifierOverride,
	type Codex,
	googleCompat,
	levels,
	type Muse,
	type Override,
	type Protocol,
	type Snapshot,
	type StoredClassifier,
	type StoredModel,
} from './schema.ts';

const gpt = /(?:^|[ /])(?:gpt[- ]?\d|chatgpt|codex\b|o\d\b)/i;
const image = /\bgpt[- ]image\b|\bgemini\S*[- ]image\b|\bgemini\b.*\bimage\b|nano[- ]?banana/i;
const excluded = /\b(?:moderation|auto[- ]review|embeddings?|rerank(?:er)?)\b/i;
const gemini = /\b(?:gemini|gemma)[- \d]/i;
const claude = /\bclaude[- ]/i;
const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

function channel(owner: string | undefined, label: string): Protocol | undefined {
	switch (owner?.toLowerCase()) {
		case 'codex':
		case 'meta':
		case 'xai':
			return 'openai-responses';
		case 'claude':
		case 'anthropic':
			return 'anthropic-messages';
		case 'google':
		case 'gemini':
		case 'gemini-interactions':
		case 'vertex':
		case 'aistudio':
		case 'google-ultra':
			return 'google-generative-ai';
		case 'openai-compatible':
		case 'openai-compatibility':
		case 'deepseek':
			return 'openai-completions';
		case 'openai':
			if (gpt.test(label)) return 'openai-responses';
			break;
		case 'antigravity':
		case 'copilot':
			if (claude.test(label)) return 'anthropic-messages';
			if (gemini.test(label)) return 'google-generative-ai';
			if (gpt.test(label)) return 'openai-responses';
	}
}

function selectProtocol(
	row: Muse,
	label: string,
	user: Override,
	match: Match | undefined,
	config: Config,
) {
	if (user.api) return user.api;
	for (const owner of [row.owned_by, row.metadata['muse-code'].family]) {
		const api = channel(owner, label);
		if (api) return api;
	}
	return match?.api ?? config.defaultProtocol;
}

function exclusionReason(m: Muse['metadata']['muse-code'], label: string, enabled?: boolean) {
	if (enabled === false) return 'disabled';
	const output = m.modalities?.output;
	if (output && !output.includes('text')) return 'no text output';
	if (enabled) return;
	const task = excluded.exec(label)?.[0].toLowerCase();
	if (task === 'auto-review') return 'auto review';
	if (task === 'embedding' || task === 'embeddings') return 'embedding';
	if (task === 'rerank' || task === 'reranker') return 'reranking';
	if (task) return task;
	if (image.test(label) || output?.includes('image')) return 'image generation';
}

interface ChatPlan {
	row: Muse;
	user: Override;
	match?: Match;
	api: Protocol;
	useCodex: boolean;
}

function route(
	row: Muse,
	config: Config,
	lookup: Lookup,
): ChatPlan | { row: Muse; reason: string } {
	const m = row.metadata['muse-code'];
	const id = row.id;
	const name = m.name ?? id;
	const label = `${id} ${name}`;
	const user: Override = config.models[id] ?? {};
	const reason = exclusionReason(m, label, user.enabled);
	if (reason) return { row, reason };
	const match = lookup(id, name, user.reference);
	if (user.reference && !match) return { row, reason: `unknown reference ${user.reference}` };
	const api = selectProtocol(row, label, user, match, config);
	if (!api) return { row, reason: 'missing api' };
	return { row, user, match, api, useCodex: api === 'openai-responses' && gpt.test(label) };
}

function efforts(
	plan: ChatPlan,
	codex: Codex | undefined,
	reasoning: boolean,
): ThinkingLevelMap | undefined {
	if (!reasoning) return;
	const { row, match, user, api } = plan;
	const variants = Object.keys(row.metadata['muse-code'].variants ?? {});
	const fromCodex = codex?.supported_reasoning_levels?.map((l) => l.effort);
	const names = fromCodex?.length ? fromCodex : variants;
	// Pi supplies defaults through high for omitted keys. The two higher levels are opt-in.
	const map: ThinkingLevelMap = { xhigh: null, max: null };
	if (!names.length && match?.exact && match.ref.reasoning) {
		Object.assign(map, match.ref.thinkingLevelMap);
	} else {
		for (const key of levels) map[key] = names.includes(key) ? key : null;
		if (names.includes('none')) map.off = api.startsWith('openai-') ? 'none' : 'off';
	}
	if (api === 'google-generative-ai') map.max = null;
	const selected = { ...map, ...user.thinkingLevelMap };
	const ordered: ThinkingLevelMap = {};
	for (const level of levels) {
		if (selected[level] !== undefined) ordered[level] = selected[level];
	}
	return ordered;
}

type Compat = NonNullable<StoredModel['compat']>;

function copyFlags<K extends keyof Compat>(
	target: Compat,
	source: Compat,
	fields: Record<K, unknown>,
) {
	for (const key of Object.keys(fields) as K[]) {
		if (source[key] !== undefined) target[key] = source[key];
	}
}

function compatibility({ api, match }: ChatPlan, codex?: Codex) {
	const compat: Compat = {};
	const ref = match?.ref;
	if (ref?.compat) {
		if (
			api === 'google-generative-ai' &&
			(ref.api === 'google-generative-ai' || ref.api === 'google-vertex')
		) {
			copyFlags(compat, ref.compat, googleCompat);
		} else if (api === 'anthropic-messages' && match?.exact && ref.api === api) {
			copyFlags(compat, ref.compat, anthropicCompat);
		}
	}
	if (codex?.supports_search_tool) {
		// Without this flag Pi folds later tool declarations into the initial system message.
		compat.supportsMidConvoSystemMessages = true;
		compat.supportsToolSearch = true;
	}
	if (codex?.supports_openai_grammar_tools) compat.supportsOpenAIGrammarTools = true;
	if (codex?.supports_reasoning_effort_updates) compat.supportsMidConvoEffort = true;
	return Object.keys(compat).length ? compat : undefined;
}

function buildChat(
	plan: ChatPlan,
	codex?: Codex,
): Omit<StoredModel, 'id' | 'name'> | { reason: string } {
	const { row, api, user, match } = plan;
	const m = row.metadata['muse-code'];
	const ref = match?.exact ? match.ref : undefined;
	function limit(codexValue = 0, museValue = 0) {
		if (codexValue > 0) return codexValue;
		if (museValue > 0) return museValue;
		return undefined;
	}
	const contextWindow =
		user.contextWindow ?? limit(codex?.context_window, m.limit?.context) ?? ref?.contextWindow;
	const maxTokens = user.maxTokens ?? limit(codex?.max_tokens, m.limit?.output) ?? ref?.maxTokens;
	const declared = [...new Set(codex?.input_modalities ?? m.modalities?.input ?? ref?.input)];
	const supported = (t: string): t is ModelInputModality => t === 'text' || t === 'image';
	const input = user.input ?? declared.filter(supported);
	const reasoning =
		user.reasoning ??
		(codex?.supported_reasoning_levels?.length
			? codex.supported_reasoning_levels.some((l) => l.effort !== 'none' && l.effort !== 'off')
			: (m.reasoning ?? ref?.reasoning));
	const thinkingLevelMap = efforts(plan, codex, !!reasoning);
	const missingLevels = reasoning && levels.every((level) => thinkingLevelMap?.[level] === null);
	if (!contextWindow || !maxTokens || !input.length || reasoning === undefined || missingLevels) {
		const missing = [
			!contextWindow && 'contextWindow',
			!maxTokens && 'maxTokens',
			!input.length && 'input',
			reasoning === undefined ? 'reasoning' : missingLevels && 'thinkingLevelMap',
		];
		return { reason: `missing ${missing.filter(Boolean).join(', ')}` };
	}
	const cost = user.cost ?? match?.ref.cost;
	const compat = compatibility(plan, codex);
	return {
		api,
		input,
		contextWindow,
		maxTokens,
		reasoning,
		...(thinkingLevelMap && { thinkingLevelMap }),
		...(cost && { cost }),
		...(compat && { compat }),
	};
}

function supportedInputs(values: string[] | undefined): ModelInputModality[] {
	const result: ModelInputModality[] = [];
	for (const value of values ?? []) {
		if ((value === 'text' || value === 'image') && !result.includes(value)) result.push(value);
	}
	return result;
}

function buildClassifier(
	row: Muse,
	user: ClassifierOverride,
	lookup: ClassifierLookup,
): Omit<StoredClassifier, 'id' | 'name'> | { reason: string } {
	if (user.enabled === false) return { reason: 'disabled' };
	const m = row.metadata['muse-code'];
	const id = row.id;
	const name = m.name ?? id;
	const match = lookup(id, name, user.reference);
	if (user.reference && !match) return { reason: `unknown reference ${user.reference}` };
	// Only exact reference matches describe a decision endpoint's own context limit.
	const ref = match?.exact ? match.ref : undefined;
	const contextWindow =
		user.contextWindow ??
		ref?.contextWindow ??
		(m.limit?.context && m.limit.context > 0 ? m.limit.context : undefined);
	if (!contextWindow) return { reason: 'missing contextWindow' };
	const input = ([user.input, ref?.input, m.modalities?.input]
		.map(supportedInputs)
		.find((list) => list.length) ?? ['text']) satisfies ModelInputModality[];
	const cost = user.cost ?? ref?.cost;
	return {
		type: 'classifier',
		api: 'openai-decisions',
		input,
		contextWindow,
		...(cost && { cost }),
	};
}

export interface CatalogViewEntry {
	type: 'chat' | 'classifier';
	id: string;
	name: string;
	model?: Model<Protocol> | ClassifierModel<'openai-decisions'>;
	reason?: string;
	priced?: boolean;
}

export function catalogModels(entries: CatalogEntry[], provider: string, root: string) {
	const models: Model<Protocol>[] = [];
	const classifiers: ClassifierModel<'openai-decisions'>[] = [];
	const catalog: CatalogViewEntry[] = [];
	for (const entry of entries) {
		const { id, name = id } = entry;
		if ('reason' in entry) {
			catalog.push({ type: entry.type ?? 'chat', id, name, reason: entry.reason });
			continue;
		}
		if (entry.type === 'classifier') {
			const model: ClassifierModel<'openai-decisions'> = {
				...entry,
				name,
				provider,
				baseUrl: endpoint(root, entry.api),
				cost: entry.cost ?? { ...zeroCost },
			};
			classifiers.push(model);
			catalog.push({ type: 'classifier', id, name, model, priced: !!entry.cost });
		} else {
			const model: Model<Protocol> = {
				...entry,
				name,
				provider,
				baseUrl: endpoint(root, entry.api),
				cost: entry.cost ?? { ...zeroCost },
			};
			models.push(model);
			catalog.push({ type: 'chat', id, name, model, priced: !!entry.cost });
		}
	}
	return { models, classifiers, allModels: [...models, ...classifiers], catalog };
}

export type ActiveCatalog = Pick<Snapshot, 'fingerprint' | 'syncedAt'> &
	ReturnType<typeof catalogModels>;

export interface Lookups {
	chat: Lookup;
	classifier: ClassifierLookup;
}

export function prepare(rows: Muse[], config: Config, lookups: Lookups) {
	if (new Set(rows.map((row) => row.id)).size !== rows.length)
		throw new Error('Duplicate Muse model ID');
	const plans = rows.map((row) => ({
		row,
		chat: route(row, config, lookups.chat),
	}));
	const descriptorOf = (row: Muse) => {
		const name = row.metadata['muse-code'].name;
		return { id: row.id, ...(name && name !== row.id && { name }) };
	};
	const classifierEntry = (row: Muse): CatalogEntry => {
		const descriptor = descriptorOf(row);
		const built = buildClassifier(row, config.classifierModels[row.id] ?? {}, lookups.classifier);
		if ('reason' in built) return { ...descriptor, type: 'classifier', reason: built.reason };
		return { ...descriptor, ...built };
	};
	const chatEntry = (
		plan: ChatPlan | { row: Muse; reason: string },
		codex?: Codex,
	): CatalogEntry => {
		const descriptor = descriptorOf(plan.row);
		if ('reason' in plan) return { ...descriptor, reason: plan.reason };
		const built = buildChat(plan, plan.useCodex ? codex : undefined);
		if ('reason' in built) return { ...descriptor, reason: built.reason };
		return { ...descriptor, ...built };
	};
	return {
		finish(entries: Codex[] = []): CatalogEntry[] {
			const byId = new Map(entries.map((e) => [e.slug, e]));
			const result: CatalogEntry[] = [];
			for (const { row, chat } of plans) {
				const codex = byId.get(row.id);
				if (codex?.supports_decisions !== true) {
					result.push(chatEntry(chat, codex));
					continue;
				}
				// Copilot routes decision-capable models to Decisions only; other channels may serve both.
				if (row.owned_by?.trim().toLowerCase() !== 'copilot') {
					result.push(chatEntry(chat, codex));
				}
				result.push(classifierEntry(row));
			}
			return result;
		},
	};
}
