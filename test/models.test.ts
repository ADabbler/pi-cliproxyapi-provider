import assert from 'node:assert/strict';
import test from 'node:test';
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import { configure, rootUrl } from '../src/config.ts';
import { prepare } from '../src/models.ts';
import { references } from '../src/references.ts';
import {
	type ConfigFile,
	configSchema,
	type Muse,
	parse,
	type StoredModel,
} from '../src/schema.ts';
import { cost, muse, reference, root } from './fixtures.ts';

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

function build(rows: Muse[], config: ConfigFile = {}) {
	return prepare(rows, configure(config), lookup).finish(root);
}
function supported(model: StoredModel) {
	return getSupportedThinkingLevels({ ...model, provider: 'custom' });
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
			{ models: { a: { api: 'openai-responses', enabled: true, cost } } },
			'config',
		),
	);
	assert.equal(config.providerId, 'cliproxyapi');
	assert.equal(config.defaultProtocol, 'openai-completions');
	assert.equal(config.models.a?.cost?.input, 3);
	for (const invalid of [
		{ apiKey: 'secret' },
		{ defaultProtocol: 'other' },
		{ models: { test: { input: ['audio'] } } },
		{ models: { test: { contextWindow: 0 } } },
		{ models: { test: { thinkingLevelMap: { ultra: 'max' } } } },
		{ models: { test: { compat: { thinkingConfig: 'level' } } } },
		{ models: { test: { reference: 'bad\nprovider/model' } } },
	]) {
		assert.throws(() => parse(configSchema, invalid, 'config'));
	}
});

test('Codex supplies regular limits, advertised levels and explicit route flags for exact GPT slugs', () => {
	const plan = prepare(
		[muse('gpt-test', 'codex', { name: 'GPT-5' }), muse('gpt-6', 'openai'), muse('other', 'xai')],
		configure({}),
		lookup,
	);
	assert.equal(plan.needsCodex, true);
	const result = plan.finish(root, [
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
	const [gpt, missing, other] = result.models;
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
	assert.equal(
		prepare(
			[muse('gpt-6', 'codex')],
			configure({ models: { 'gpt-6': { api: 'openai-completions' } } }),
			lookup,
		).needsCodex,
		false,
	);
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

test('excluded models retain their specific task or missing fields', () => {
	const rows = [
		muse('gpt-image-2', 'openai'),
		muse('gemini-3-flash-image', 'gemini'),
		muse('nano-banana'),
		muse('copilot/gpt-6-decisions', 'copilot'),
		muse('codex-auto-review', 'openai'),
		muse('safety', 'plugin', { supports_decisions: true }),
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
	const plan = prepare(
		rows,
		configure({
			models: {
				disabled: { enabled: false },
				images: { enabled: true },
				safety: { enabled: true },
			},
		}),
		lookup,
	);
	assert.equal(plan.needsCodex, false);
	const result = plan.finish(root);
	assert.deepEqual(result.models, []);
	const reason = (id: string) => result.details.find((d) => d.id === id)?.reason;
	assert.ok(reason('safety'));
	assert.notEqual(reason('safety'), reason('copilot/gpt-6-decisions'));
	assert.notEqual(reason('safety'), reason('text-embedding-3'));
	assert.ok(reason('no-output')?.includes('maxTokens'));
	assert.ok(reason('unknown-levels')?.includes('thinkingLevelMap'));
	const enabled = build(
		[
			muse('nano-banana', 'gemini', {
				modalities: { input: ['image', 'text', 'video', 'pdf'], output: ['text', 'image'] },
			}),
			muse('decision-assistant'),
		],
		{ models: { 'nano-banana': { enabled: true }, 'decision-assistant': { enabled: true } } },
	);
	assert.deepEqual(enabled.models[0]?.input, ['image', 'text']);
	assert.equal(enabled.models[1]?.id, 'decision-assistant');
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
	assert.ok(result.details[1]?.reason?.includes('contextWindow'));
	assert.ok(result.details[2]?.reason?.includes('other/non-existent'));
});
