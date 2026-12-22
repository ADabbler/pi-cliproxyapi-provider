import type { ModelInputModality, ThinkingLevelMap } from '@earendil-works/pi-ai';
import { type Config, endpoint } from './config.ts';
import type { Lookup, Match } from './references.ts';
import {
	anthropicCompat,
	type Codex,
	type Diagnosis,
	googleCompat,
	levels,
	type Muse,
	type Override,
	type Protocol,
	type StoredModel,
} from './schema.ts';

const gpt = /(?:^|[ /])(?:gpt[- ]?\d|chatgpt|codex\b|o\d\b)/i;
const image = /\bgpt[- ]image\b|\bgemini\S*[- ]image\b|\bgemini\b.*\bimage\b|nano[- ]?banana/i;
const excluded =
	/\b(?:decisions?|classifier|moderation|auto[- ]review|embeddings?|rerank(?:er)?)\b/i;
const gemini = /\b(?:gemini|gemma)[- \d]/i;
const claude = /\bclaude[- ]/i;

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

function referenceName(match: Match) {
	return `${match.ref.source} ${match.ref.provider}/${match.ref.id}${match.exact ? '' : ' (base model)'}`;
}

function selectProtocol(
	row: Muse,
	label: string,
	user: Override,
	match: Match | undefined,
	config: Config,
) {
	if (user.api) return { api: user.api, source: 'config' };
	for (const owner of [row.owned_by, row.metadata['muse-code'].family]) {
		const api = channel(owner, label);
		if (api) return { api, source: `CPA ${owner}` };
	}
	if (match?.api) return { api: match.api, source: referenceName(match) };
	return { api: config.defaultProtocol, source: 'defaultProtocol' };
}

function exclusionReason(m: Muse['metadata']['muse-code'], label: string, enabled?: boolean) {
	if (enabled === false) return 'disabled';
	if (m.supports_decisions) return 'classifier';
	const output = m.modalities?.output;
	if (output && !output.includes('text')) return 'no text output';
	if (enabled) return;
	const task = excluded.exec(label)?.[0].toLowerCase();
	if (task === 'decision' || task === 'decisions' || task === 'classifier')
		return 'classifier name';
	if (task === 'auto-review') return 'auto review';
	if (task === 'embeddings') return 'embedding';
	if (task === 'rerank' || task === 'reranker') return 'reranking';
	if (task) return task;
	if (image.test(label) || output?.includes('image')) return 'image generation';
}

function route(row: Muse, config: Config, lookup: Lookup) {
	const m = row.metadata['muse-code'];
	const id = row.id;
	const name = m.name ?? id;
	const label = `${id} ${name}`;
	const user: Override = config.models[id] ?? {};
	const details: Diagnosis = { id, name, route: '', price: 'unknown' };
	const base = { row, user, details };
	const reason = exclusionReason(m, label, user.enabled);
	if (reason) {
		details.reason = reason;
		return { ...base, api: null, match: undefined, useCodex: false };
	}
	const match = lookup(id, name, user.reference);
	const { api, source } = selectProtocol(row, label, user, match, config);
	details.route = source;
	if (user.reference && !match) details.reason = `unknown reference ${user.reference}`;
	else if (!api) details.reason = 'missing api';
	return {
		...base,
		match,
		api,
		useCodex: !details.reason && api === 'openai-responses' && gpt.test(label),
	};
}
type Route = ReturnType<typeof route>;

function efforts(
	plan: Route,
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
		if (names.includes('none')) map.off = api?.startsWith('openai-') ? 'none' : 'off';
	}
	if (api === 'google-generative-ai') map.max = null;
	return { ...map, ...user.thinkingLevelMap };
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

function compatibility({ api, match }: Route, codex?: Codex) {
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

function build(root: string, plan: Route, codex?: Codex): StoredModel | undefined {
	const { row, api, user, match, details } = plan;
	if (details.reason || !api) return;
	if (codex?.supports_decisions) {
		details.reason = 'classifier';
		return;
	}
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
		details.reason = `missing ${missing.filter(Boolean).join(', ')}`;
		return;
	}
	const cost = user.cost ?? match?.ref.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	if (user.cost) details.price = 'config';
	else if (match) details.price = referenceName(match);
	else details.price = 'unknown (counted as zero)';
	const compat = compatibility(plan, codex);
	return {
		id: row.id,
		name: details.name,
		api,
		baseUrl: endpoint(root, api),
		input,
		cost,
		contextWindow,
		maxTokens,
		reasoning,
		...(thinkingLevelMap && { thinkingLevelMap }),
		...(compat && { compat }),
	};
}

export function prepare(rows: Muse[], config: Config, lookup: Lookup) {
	if (new Set(rows.map((row) => row.id)).size !== rows.length)
		throw new Error('Duplicate Muse model ID');
	const plans = rows.map((row) => route(row, config, lookup));
	return {
		needsCodex: plans.some((p) => p.useCodex),
		finish(root: string, entries: Codex[] = []) {
			const byId = new Map(entries.map((e) => [e.slug, e]));
			const models: StoredModel[] = [];
			for (const p of plans) {
				const model = build(root, p, p.useCodex ? byId.get(p.row.id) : undefined);
				if (model) models.push(model);
			}
			return { models, details: plans.map((p) => p.details) };
		},
	};
}
