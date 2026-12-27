import type { ModelCost, ModelInputModality, ThinkingLevelMap } from '@earendil-works/pi-ai';
import {
	getBuiltinClassifierModels,
	getBuiltinModels,
	getBuiltinProviders,
} from '@earendil-works/pi-ai/providers/all';
import { type Protocol, type PublicCache, protocols, type StoredModel } from './schema.ts';

interface Reference {
	id: string;
	name: string;
	provider: string;
	api: string;
	cost: ModelCost;
	reasoning: boolean;
	input: ModelInputModality[];
	thinkingLevelMap?: ThinkingLevelMap;
	contextWindow: number;
	maxTokens: number;
	compat?: StoredModel['compat'];
}
export interface ClassifierReference {
	id: string;
	name: string;
	provider: string;
	input: ModelInputModality[];
	contextWindow: number;
	cost?: ModelCost;
}
export interface Match {
	ref: Reference;
	exact: boolean;
	api: Protocol | undefined;
}
export interface ClassifierMatch {
	ref: ClassifierReference;
	exact: boolean;
}
function asProtocol(api: string): Protocol | undefined {
	if (api === 'openai-codex-responses' || api === 'azure-openai-responses')
		return 'openai-responses';
	if (api === 'google-vertex' || api === 'google-interactions') return 'google-generative-ai';
	return protocols.find((p) => p === api);
}

const normalized = (value: string) =>
	value
		.toLowerCase()
		.replace(/[\s_.:/-]+/g, '-')
		.replace(/^-|-$/g, '');
const leaf = (id: string) => id.slice(id.lastIndexOf('/') + 1);

function official(model: { id: string; provider: string }) {
	const id = normalized(leaf(model.id));
	const vendor = model.provider;
	if (/^gpt-|^o\d\b|^codex-/.test(id)) {
		if (vendor === 'openai') return 2;
		return Number(vendor === 'openai-codex');
	}
	if (/^claude-/.test(id)) return Number(vendor === 'anthropic');
	if (/^gemini-|^gemma-/.test(id)) return Number(vendor === 'google');
	if (/^glm-/.test(id)) return Number(vendor === 'zai');
	if (/^grok-/.test(id)) return Number(vendor === 'xai');
	if (/^kimi-/.test(id)) return Number(vendor === 'moonshotai');
	if (/^mimo-/.test(id)) return Number(vendor === 'xiaomi');
	return Number(id.startsWith(`${vendor}-`));
}

function indexRefs<T extends { id: string; name: string; provider: string }>(refs: T[]) {
	const byName = new Map<string, T[]>();
	const full = new Map<string, T>();
	for (const ref of refs) {
		const key = `${ref.provider}/${ref.id}`;
		if (full.has(key)) continue;
		full.set(key, ref);
		for (const name of new Set([ref.id, leaf(ref.id), ref.name].map(normalized))) {
			const group = byName.get(name) ?? [];
			group.push(ref);
			byName.set(name, group);
		}
	}
	return (
		id: string,
		name: string,
		reference?: string,
	): { list: T[]; exact: boolean } | undefined => {
		if (reference) {
			const ref = full.get(reference);
			return ref ? { list: [ref], exact: true } : undefined;
		}
		const names = [...new Set([id, leaf(id), name].map(normalized))];
		const bases = new Set<string>();
		for (const token of names) {
			for (const boundary of token.matchAll(/[^\p{L}\p{N}]+/gu)) {
				if (boundary.index > 0) bases.add(token.slice(0, boundary.index));
			}
		}
		const prefixes = [...bases].sort((a, b) => b.length - a.length);
		for (const token of [...names, ...prefixes]) {
			const group = byName.get(token);
			if (!group) continue;
			const best = Math.max(...group.map(official));
			return { list: group.filter((m) => official(m) === best), exact: names.includes(token) };
		}
		return undefined;
	};
}

export function references(data: PublicCache['data'] = {}, includeBuiltins = true) {
	const items: Reference[] = [];
	for (const [provider, entries] of Object.entries(data)) {
		for (const m of entries) {
			if (m.type !== 'classifier') items.push({ ...m, provider });
		}
	}
	if (includeBuiltins) {
		for (const provider of getBuiltinProviders()) {
			for (const m of getBuiltinModels(provider)) items.push(m);
		}
	}
	const candidates = indexRefs(items);
	return (id: string, name: string, reference?: string): Match | undefined => {
		const found = candidates(id, name, reference);
		if (!found) return;
		const { list, exact } = found;
		const ref = list.find((m) => m.cost.input || m.cost.output) ?? list[0];
		if (!ref) return undefined;
		if (reference) return { ref, exact: true, api: asProtocol(ref.api) };
		const apis = new Set(list.map((m) => asProtocol(m.api)).filter(Boolean));
		return { ref, exact, api: apis.size === 1 ? [...apis][0] : undefined };
	};
}
export type Lookup = ReturnType<typeof references>;

export function classifierReferences(data: PublicCache['data'] = {}, includeBuiltins = true) {
	const items: ClassifierReference[] = [];
	for (const [provider, entries] of Object.entries(data)) {
		for (const m of entries) {
			if (m.type !== 'classifier') continue;
			const { id, name, input, contextWindow, cost } = m;
			items.push({ id, name: name ?? id, provider, input, contextWindow, ...(cost && { cost }) });
		}
	}
	if (includeBuiltins) {
		for (const provider of getBuiltinProviders()) {
			for (const m of getBuiltinClassifierModels(provider)) items.push(m);
		}
	}
	const candidates = indexRefs(items);
	return (id: string, name: string, reference?: string): ClassifierMatch | undefined => {
		const found = candidates(id, name, reference);
		if (!found) return;
		const { list, exact } = found;
		const ref = list.find((m) => m.cost && (m.cost.input || m.cost.output)) ?? list[0];
		return ref ? { ref, exact } : undefined;
	};
}
export type ClassifierLookup = ReturnType<typeof classifierReferences>;
