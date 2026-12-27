import assert from 'node:assert/strict';
import test from 'node:test';
import { getSupportedThinkingLevels as supported } from '@earendil-works/pi-ai';
import { configure, rootUrl } from '../src/config.ts';
import { catalogModels, prepare } from '../src/models.ts';
import { classifierReferences, references } from '../src/references.ts';
import {
	type Codex,
	type ConfigFile,
	configSchema,
	type Muse,
	parse,
	snapshotSchema,
} from '../src/schema.ts';
import { classifierRef, codex, cost, muse, reference, root } from './fixtures.ts';

const lookup = references(
	{
		anthropic: [
			{
				...reference('claude-sonnet-4-6', 'anthropic-messages', 'Claude Sonnet 4.6'),
				reasoning: true,
				thinkingLevelMap: { max: 'max' },
				compat: { forceAdaptiveThinking: true },
			},
		],
		reseller: [
			reference('claude-sonnet-4-6', 'openai-completions'),
			reference('shared', 'openai-responses'),
		],
		partner: [reference('shared', 'anthropic-messages'), reference('hy4', 'openai-completions')],
		minimax: [
			reference('minimax-m4', 'openai-completions'),
			{ ...reference('minimax-m4-highspeed', 'openai-completions'), cost: { ...cost, input: 6 } },
		],
	},
	false,
);
const clsLookup = classifierReferences(
	{
		'github-copilot': [
			{
				...classifierRef('gpt-6-luna-decisions', 872000, 'GPT-6 Luna Decisions'),
				input: ['text', 'image'],
			},
		],
		openai: [classifierRef('gpt-6-luna', 922000, 'GPT-6 Luna')],
		typesafe: [classifierRef('jev-latest', 64000, 'Jev')],
	},
	false,
);
const lookups = { chat: lookup, classifier: clsLookup };

function build(rows: Muse[], config: ConfigFile = {}, codexRows: Codex[] = []) {
	const entries = prepare(rows, configure(config), lookups).finish(codexRows);
	return catalogModels(entries, 'custom', root);
}

test('config validates addresses, defaults, overrides and unsupported fields', () => {
	assert.equal(rootUrl('https://example.org/prefix///'), 'https://example.org/prefix');
	assert.equal(rootUrl('https://example.org/v1'), 'https://example.org');
	assert.equal(rootUrl('https://example.org/sub/v1beta/'), 'https://example.org/sub');
	for (const bad of [
		'http://host?key=a',
		'http://host?',
		'http://host/prefix#',
		'http://user@host',
		'file:///dir',
		'localhost:8317',
	]) {
		assert.throws(() => rootUrl(bad));
	}
	assert.throws(() => rootUrl('example.org'), 'starting with http:// or https://');
	assert.throws(() => configure({ providerId: 'openai' }));
	const config = configure(
		parse(
			configSchema,
			{
				models: { a: { api: 'openai-responses', enabled: true, cost } },
				classifierModels: { b: { enabled: false, contextWindow: 32000 } },
			},
			'config',
		),
	);
	assert.equal(config.providerId, 'cliproxyapi');
	assert.equal(config.defaultProtocol, 'openai-completions');
	assert.equal(config.models.a?.cost?.input, 3);
	assert.equal(config.classifierModels.b?.contextWindow, 32000);
	assert.deepEqual(configure({}).classifierModels, {});
	for (const invalid of [
		{ apiKey: 'secret' },
		{ defaultProtocol: 'other' },
		{ models: { test: { input: ['audio'] } } },
		{ models: { test: { contextWindow: 0 } } },
		{ models: { test: { thinkingLevelMap: { ultra: 'max' } } } },
		{ models: { test: { compat: { thinkingConfig: 'level' } } } },
		{ models: { test: { reference: 'bad\nprovider/model' } } },
		{ classifierModels: { test: { api: 'openai-responses' } } },
		{ classifierModels: { test: { contextWindow: 0 } } },
		{ classifierModels: { test: { reference: 'not-qualified' } } },
	]) {
		assert.throws(() => parse(configSchema, invalid, 'config'));
	}
});

test('Codex supplies regular limits, advertised levels and explicit route flags for exact GPT slugs', () => {
	const plan = prepare(
		[muse('gpt-test', 'codex', { name: 'GPT-5' }), muse('gpt-6', 'openai'), muse('other', 'xai')],
		configure({}),
		lookups,
	);
	const entries = plan.finish([
		{
			slug: 'gpt-test',
			context_window: 32000,
			max_tokens: 4224,
			input_modalities: ['text', 'text', 'audio'],
			supported_reasoning_levels: ['none', 'low', 'max', 'ultra', 'persistent'].map((effort) => ({
				effort,
			})),
			supports_openai_grammar_tools: true,
			supports_search_tool: false,
		},
		{ slug: 'gpt-6-extra', context_window: 9, max_tokens: 8 },
		{ slug: 'other', context_window: 99 },
	]);
	const [gpt, missing, other] = catalogModels(entries, 'custom', root).models;
	assert.ok(gpt && missing && other);
	assert.equal(gpt.contextWindow, 32000);
	assert.equal(gpt.maxTokens, 4224);
	assert.deepEqual(gpt.input, ['text']);
	assert.deepEqual(gpt.compat, { supportsOpenAIGrammarTools: true });
	assert.deepEqual(supported(gpt), ['off', 'low', 'max']);
	assert.equal(gpt.thinkingLevelMap?.off, 'none');
	assert.equal(gpt.thinkingLevelMap?.xhigh, null);
	assert.equal(missing.contextWindow, 131072);
	assert.equal(other.contextWindow, 131072);
	assert.equal(missing.compat, undefined);
	assert.equal(other.compat, undefined);
});

test('model family, channel and per-ID choices have priority over defaults', () => {
	const { models } = build(
		[
			muse('work', 'claude'),
			muse('Gemini-3-pro', 'antigravity'),
			muse('claude-sonnet-4-6', 'antigravity'),
			muse('grok', 'xai'),
			muse('gpt-6', 'openai'),
			muse('local', 'workbuddy'),
			muse('unrelated', 'openai'),
		],
		{ models: { 'gpt-6': { api: 'openai-completions' } } },
	);
	assert.deepEqual(
		models.map((m) => [m.api, m.baseUrl.slice(root.length)]),
		[
			['anthropic-messages', ''],
			['google-generative-ai', '/v1beta'],
			['anthropic-messages', ''],
			['openai-responses', '/v1'],
			['openai-completions', '/v1'],
			['openai-completions', '/v1'],
			['openai-completions', '/v1'],
		],
	);
	assert.deepEqual(models[2]?.compat, { forceAdaptiveThinking: true });
});

test('aliases, display names and longest suffix matches retain the actual CPA limits and IDs', () => {
	const rows = [
		muse('my/claude-sonnet-4-6-extended', 'gateway'),
		muse('alias', 'workbuddy', { name: 'Claude Sonnet 4.6', variants: {} }),
		muse('hy4std', 'workbuddy', { name: 'Hy4' }),
		muse('minimax-m4-highspeed-special'),
		muse('claude-sonnet-4-60'),
		muse('shared'),
	];
	const { models } = build(rows, { defaultProtocol: null });
	assert.deepEqual(
		models.map((m) => m.id),
		rows.slice(0, 4).map((r) => r.id),
	);
	assert.equal(models[0]?.api, 'anthropic-messages');
	assert.equal(models[0]?.cost.input, cost.input);
	assert.equal(models[0]?.compat, undefined);
	const alias = models[1];
	assert.ok(alias);
	assert.equal(alias.contextWindow, 131072);
	assert.deepEqual(alias.compat, { forceAdaptiveThinking: true });
	assert.ok(supported(alias).includes('high'));
	assert.ok(supported(alias).includes('max'));
	assert.equal(models[2]?.api, 'openai-completions');
	assert.equal(models[3]?.cost.input, 6);
	const result = build([muse('shared'), muse('unknown')]);
	assert.deepEqual(
		result.models.map((m) => m.api),
		['openai-completions', 'openai-completions'],
	);
	assert.equal(result.models[1]?.cost.input, 0);
});

test('excluded models retain their specific task or missing fields without classifier name rules', () => {
	const rows = [
		muse('gpt-image-2', 'openai'),
		muse('gemini-3-flash-image', 'gemini'),
		muse('nano-banana'),
		muse('codex-auto-review', 'openai'),
		muse('content-moderation'),
		muse('text-embedding-3'),
		muse('text-embeddings'),
		muse('ranker', 'community', { name: 'Rerank' }),
		muse('bge-reranker-v2'),
		muse('unknown-levels', 'plugin', { variants: {} }),
		muse('no-output', 'plugin', { limit: { context: 1 } }),
		muse('disabled'),
		muse('audio', 'other', { modalities: { input: ['audio'] } }),
		muse('images', 'other', { modalities: { output: ['image'] } }),
	];
	const result = build(rows, {
		models: {
			disabled: { enabled: false },
			images: { enabled: true },
		},
	});
	assert.deepEqual(result.models, []);
	assert.ok(result.catalog.every((entry) => entry.type === 'chat'));
	const reason = (id: string) => result.catalog.find((d) => d.id === id)?.reason;
	assert.ok(reason('content-moderation'));
	assert.notEqual(reason('content-moderation'), reason('text-embedding-3'));
	assert.equal(reason('text-embedding-3'), 'embedding');
	assert.equal(reason('text-embeddings'), 'embedding');
	assert.equal(reason('codex-auto-review'), 'auto review');
	assert.ok(reason('no-output')?.includes('maxTokens'));
	assert.ok(reason('unknown-levels')?.includes('thinkingLevelMap'));

	// Names with decision/classifier words are never excluded by name alone.
	const named = build([
		muse('copilot/gpt-6-decisions', 'copilot'),
		muse('decision-assistant', 'plugin'),
		muse('classifier-turbo', 'plugin'),
	]);
	assert.deepEqual(
		named.models.map((m) => m.id),
		['copilot/gpt-6-decisions', 'decision-assistant', 'classifier-turbo'],
	);
	assert.equal(named.classifiers.length, 0);

	const enabled = build(
		[
			muse('nano-banana', 'gemini', {
				modalities: { input: ['image', 'text', 'video', 'pdf'], output: ['text', 'image'] },
			}),
		],
		{ models: { 'nano-banana': { enabled: true } } },
	);
	assert.deepEqual(enabled.models[0]?.input, ['image', 'text']);
});

test('manual models take precedence and estimates never supply missing limits from a suffix', () => {
	const rows = [
		muse('custom', 'plugin', { limit: {} }),
		muse('minimax-m4-pro', 'plugin', { limit: {} }),
		muse('bad-ref'),
	];
	const result = build(rows, {
		models: {
			custom: {
				reference: 'anthropic/claude-sonnet-4-6',
				contextWindow: 8000,
				input: ['text'],
				cost: { ...cost, output: 17 },
				reasoning: false,
			},
			'bad-ref': { reference: 'other/non-existent' },
		},
	});
	const [one] = result.models;
	assert.ok(one);
	assert.equal(one.contextWindow, 8000);
	assert.equal(one.maxTokens, 32000);
	assert.equal(one.cost.output, 17);
	assert.deepEqual(supported(one), ['off']);
	assert.equal(result.models.length, 1);
	assert.ok(result.catalog[1]?.reason?.includes('contextWindow'));
	assert.ok(result.catalog[2]?.reason?.includes('other/non-existent'));
});

test('classifier discovery uses only exact Codex supports_decisions and treats Copilot as classifier-only', () => {
	const result = build(
		[
			muse('copilot/gpt-6-luna-decisions', 'copilot', {
				name: 'GPT-6 Luna Decisions',
				limit: { context: 272000, output: 8192 },
			}),
			muse('copilot/leaf-only', 'copilot', { name: 'Leaf' }),
		],
		{},
		[
			codex('copilot/gpt-6-luna-decisions', { supports_decisions: true, context_window: 999999 }),
			// Leaf-only slug does not match Muse ID "copilot/leaf-only".
			codex('leaf-only', { supports_decisions: true }),
		],
	);
	// Copilot decision model never produces a chat entry.
	assert.ok(
		!result.catalog.some(
			(entry) => entry.type === 'chat' && entry.id === 'copilot/gpt-6-luna-decisions',
		),
	);
	const copilotCls = result.classifiers.find((m) => m.id === 'copilot/gpt-6-luna-decisions');
	assert.ok(copilotCls);
	assert.equal(copilotCls.type, 'classifier');
	assert.equal(copilotCls.api, 'openai-decisions');
	assert.equal(copilotCls.baseUrl, `${root}/v1`);
	// Exact classifier reference supplies the Decisions context limit, never Codex template context_window.
	assert.equal(copilotCls.contextWindow, 872000);
	assert.deepEqual(copilotCls.input, ['text', 'image']);

	// Non-Copilot dual-capability model supplies both entries with its original CPA ID.
	const dual = build(
		[muse('gpt-6-luna', 'openai', { limit: { context: 272000, output: 128000 }, reasoning: true })],
		{},
		[codex('gpt-6-luna', { supports_decisions: true, context_window: 272000 })],
	);
	assert.deepEqual(
		dual.models.map((m) => m.id),
		['gpt-6-luna'],
	);
	assert.deepEqual(
		dual.classifiers.map((m) => m.id),
		['gpt-6-luna'],
	);
	assert.equal(dual.models[0]?.contextWindow, 272000);
	assert.equal(dual.classifiers[0]?.contextWindow, 922000);
	assert.deepEqual(
		dual.catalog.filter((entry) => entry.id === 'gpt-6-luna').map((entry) => entry.type),
		['chat', 'classifier'],
	);

	// A flagged leaf name is insufficient when the full Muse ID does not match.
	assert.ok(!result.classifiers.some((m) => m.id === 'copilot/leaf-only'));
});

test('classifier overrides apply independently and never silently ignore limits', () => {
	const result = build(
		[
			muse('gpt-6-luna', 'openai', { limit: { context: 1000, output: 2000 } }),
			muse('copilot/only', 'copilot', { limit: { context: 50000 } }),
			muse('copilot/no-context', 'copilot', { limit: {}, modalities: { output: ['text'] } }),
			muse('copilot/bad-ref', 'copilot', { limit: { context: 50000 } }),
		],
		{
			models: { 'gpt-6-luna': { contextWindow: 12345, enabled: true } },
			classifierModels: {
				'gpt-6-luna': { contextWindow: 500000 },
				'copilot/only': { enabled: false },
				'copilot/no-context': { input: ['text'] },
				'copilot/bad-ref': { reference: 'anthropic/claude-sonnet-4-6' },
			},
		},
		[
			codex('gpt-6-luna', { supports_decisions: true }),
			codex('copilot/only', { supports_decisions: true }),
			codex('copilot/no-context', { supports_decisions: true }),
			codex('copilot/bad-ref', { supports_decisions: true }),
		],
	);
	// Chat and classifier contextWindow overrides do not cross-contaminate.
	assert.equal(result.models.find((m) => m.id === 'gpt-6-luna')?.contextWindow, 12345);
	assert.equal(result.classifiers.find((m) => m.id === 'gpt-6-luna')?.contextWindow, 500000);

	const find = (id: string) =>
		result.catalog.find((entry) => entry.type === 'classifier' && entry.id === id);
	assert.equal(find('copilot/only')?.reason, 'disabled');
	assert.equal(find('copilot/no-context')?.reason, 'missing contextWindow');
	assert.ok(find('copilot/bad-ref')?.reason?.includes('anthropic/claude-sonnet-4-6'));

	// Prefix-only reference matches never supply contextWindow.
	const partial = build([muse('jev-latest-custom', 'plugin', { limit: {} })], {}, [
		codex('jev-latest-custom', { supports_decisions: true }),
	]);
	assert.equal(partial.classifiers.length, 0);
	assert.equal(
		partial.catalog.find((entry) => entry.type === 'classifier')?.reason,
		'missing contextWindow',
	);

	// Explicit reference resolves classifier reference entries in provider/model-id form.
	const explicit = build(
		[muse('my-alias', 'plugin', { limit: {} })],
		{ classifierModels: { 'my-alias': { reference: 'typesafe/jev-latest' } } },
		[codex('my-alias', { supports_decisions: true })],
	);
	assert.equal(explicit.classifiers[0]?.contextWindow, 64000);
	assert.equal(explicit.classifiers[0]?.id, 'my-alias');
});

test('snapshot distinguishes model types and reference lookups isolate classifiers', () => {
	const base = {
		fingerprint: 'a'.repeat(64),
		syncedAt: 1,
	};
	const entries = [
		{
			id: 'shared',
			api: 'openai-completions',
			input: ['text'],
			contextWindow: 10,
			maxTokens: 5,
			reasoning: false,
		},
		{
			id: 'shared',
			type: 'classifier',
			api: 'openai-decisions',
			input: ['text'],
			contextWindow: 20,
		},
	];
	assert.equal(parse(snapshotSchema, { ...base, models: entries }, 'snapshot').models.length, 2);
	assert.throws(
		() =>
			parse(
				snapshotSchema,
				{ ...base, models: [entries[1], { ...entries[1], contextWindow: 30 }] },
				'snapshot',
			),
		/duplicate/i,
	);

	const data = { test: [classifierRef('shared')] };
	const classifier = classifierReferences(data, false);
	assert.equal(classifier('shared', 'shared')?.ref.contextWindow, 64000);
	const chat = references(data, false);
	assert.equal(chat('shared', 'shared'), undefined);
});
