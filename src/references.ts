import type { ModelCost, ModelInputModality, ThinkingLevelMap } from '@earendil-works/pi-ai';
import { getBuiltinModels, getBuiltinProviders } from '@earendil-works/pi-ai/providers/all';
import { type Protocol, type PublicCache, protocols } from './schema.ts';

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
	adaptive: boolean;
	source: string;
}
export interface Match {
	ref: Reference;
	exact: boolean;
	api: Protocol | undefined;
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

function official(model: Reference) {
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

export function references(data: PublicCache['data'] = {}, includeBuiltins = true) {
	const byName = new Map<string, Reference[]>();
	const full = new Map<string, Reference>();
	function add(ref: Reference) {
		const key = `${ref.provider}/${ref.id}`;
		if (full.has(key)) return;
		full.set(key, ref);
		for (const name of new Set([ref.id, leaf(ref.id), ref.name].map(normalized))) {
			const group = byName.get(name) ?? [];
			group.push(ref);
			byName.set(name, group);
		}
	}
	for (const [provider, entries] of Object.entries(data)) {
		for (const m of entries)
			add({ ...m, provider, source: 'pi.dev', adaptive: m.compat?.forceAdaptiveThinking === true });
	}
	if (includeBuiltins) {
		for (const provider of getBuiltinProviders()) {
			for (const m of getBuiltinModels(provider)) {
				add({
					...m,
					source: 'Pi',
					adaptive:
						m.api === 'anthropic-messages' &&
						(m.compat as { forceAdaptiveThinking?: boolean } | undefined)?.forceAdaptiveThinking ===
							true,
				});
			}
		}
	}
	return (id: string, name: string, reference?: string): Match | undefined => {
		if (reference) {
			const ref = full.get(reference);
			return ref ? { ref, api: asProtocol(ref.api), exact: true } : undefined;
		}
		const names = [...new Set([id, leaf(id), name].map(normalized))];
		const bases = new Set<string>();
		for (const token of names) {
			for (let i = token.lastIndexOf('-'); i > 0; i = token.lastIndexOf('-', i - 1)) {
				bases.add(token.slice(0, i));
			}
		}
		const prefixes = [...bases].sort((a, b) => b.length - a.length);
		for (const token of [...names, ...prefixes]) {
			const group = byName.get(token);
			if (!group) continue;
			const best = Math.max(...group.map(official));
			const matches = group.filter((m) => official(m) === best);
			const apis = new Set(matches.map((m) => asProtocol(m.api)).filter(Boolean));
			const ref = matches.find((m) => m.cost.input || m.cost.output) ?? matches[0];
			if (!ref) continue;
			return {
				ref,
				exact: names.includes(token),
				api: apis.size === 1 ? [...apis][0] : undefined,
			};
		}
	};
}
export type Lookup = ReturnType<typeof references>;
