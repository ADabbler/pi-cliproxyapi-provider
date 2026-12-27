import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { type AuthInteraction, PI_AI_VERSION } from '@earendil-works/pi-ai';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { readFile, writeFile } from '../src/config.ts';
import type { PiDevWarning } from '../src/discovery.ts';
import { modelCatalog, parse, publicCacheSchema, snapshotSchema } from '../src/schema.ts';
import {
	classifierRef,
	codex,
	env,
	intercept,
	key,
	muse,
	reference,
	root,
	runtime,
	sandbox,
	server,
} from './fixtures.ts';

function prompts(url: string): AuthInteraction {
	return {
		async prompt(prompt) {
			return prompt.type === 'text' ? url : key;
		},
		notify() {},
	};
}

test('first login writes editable defaults and only the API key credential to Pi', async (t) => {
	const dir = sandbox(t, null);
	const { provider } = runtime(dir.directory, {});
	const pi = await ModelRuntime.create({
		authPath: dir.authPath,
		modelsPath: null,
		refreshOnCreate: false,
	});
	pi.registerNativeProvider(provider);
	await pi.login(provider.id, 'api_key', prompts(`${root}/v1`));
	assert.deepEqual(JSON.parse(readFileSync(dir.authPath, 'utf8')), {
		cliproxyapi: { type: 'api_key', key },
	});
	const expected = {
		providerId: 'cliproxyapi',
		providerName: 'CLIProxyAPI',
		baseUrl: root,
		defaultProtocol: 'openai-completions',
		autoUpdatePiDev: true,
		models: {},
		classifierModels: {},
	};
	const saved = dir.load();
	assert.deepEqual(saved, expected);
	assert.deepEqual(Object.keys(saved), Object.keys(expected));
});

test('Pi login keeps config, saves the key only with Pi and restores final models offline', async (t) => {
	const config = {
		providerName: 'Office',
		providerId: 'home',
		autoUpdatePiDev: false,
		models: { private: { reasoning: false } },
	};
	const dir = sandbox(t, config);
	const requests = server(
		t,
		[muse('private'), muse('gpt-5', 'codex')],
		[{ slug: 'gpt-5', max_tokens: 7200 }],
	);
	const first = runtime(dir.directory, {});
	assert.equal(first.provider.id, 'home');
	assert.equal(first.provider.name, 'Office');
	await first.models.login('home', 'api_key', prompts(`${root}/`));
	const saved = dir.load();
	assert.deepEqual(Object.keys(saved), [...Object.keys(config), 'baseUrl']);
	assert.deepEqual(saved, { ...config, baseUrl: root });
	assert.equal((await first.models.refresh()).errors.size, 0);
	assert.deepEqual(
		requests.map((r) => r.url),
		[`${root}/muse-code/models`, `${root}/v1/models?client_version=pi`],
	);
	for (const r of requests) {
		assert.equal(r.headers.get('authorization'), `Bearer ${key}`);
		assert.equal(r.method, 'GET');
		assert.equal(r.redirect, 'error');
	}
	for (const path of [dir.snapshot, dir.settings])
		assert.ok(!readFileSync(path, 'utf8').includes(key));
	const offline = runtime(dir.directory, { PI_OFFLINE: '1' }, first.credentials);
	await offline.models.refresh();
	assert.equal(requests.length, 2);
	assert.equal(offline.models.getModel('home', 'private')?.reasoning, false);
	assert.equal(offline.models.getModel('home', 'gpt-5')?.maxTokens, 7200);
	await offline.models.login('home', 'api_key', prompts(''));
	assert.equal(dir.load().baseUrl, root);
	await offline.models.logout('home');
	await offline.models.refresh({ allowNetwork: false });
	assert.deepEqual(offline.provider.getModels(), []);
});

test('cancelled login and incomplete environment do not save a URL or combine credentials', async (t) => {
	const dir = sandbox(t);
	const requests = server(t, []);
	const { models } = runtime(dir.directory, { CPA_API_KEY: key });
	await assert.rejects(
		models.login('cliproxyapi', 'api_key', {
			async prompt(p) {
				if (p.type === 'text') return root;
				throw new Error('cancelled');
			},
			notify() {},
		}),
	);
	assert.equal(dir.load().baseUrl, undefined);
	await models.refresh();
	assert.equal(requests.length, 0);
});

test('saved login uses the configured URL and never restores models from another server', async (t) => {
	const dir = sandbox(t);
	const requests = intercept(t, (request) =>
		request.url.includes('/muse-code/')
			? Response.json({ data: [muse('test')] })
			: Response.json({ models: [] }),
	);
	const first = runtime(dir.directory, {
		CPA_BASE_URL: 'https://unused.invalid',
		CPA_API_KEY: randomUUID(),
	});
	await first.models.login('cliproxyapi', 'api_key', prompts(root));
	await first.models.refresh();
	assert.equal(requests[0]?.url, `${root}/muse-code/models`);
	assert.equal(requests.length, 2);
	writeFile(dir.settings, { ...dir.load(), baseUrl: 'https://new.invalid' });
	const other = runtime(dir.directory, env, first.credentials);
	await other.models.refresh({ allowNetwork: false });
	assert.equal(other.provider.getModels().length, 0);
	await other.models.refresh();
	assert.equal(requests.length, 4);
	assert.equal(requests[2]?.url, 'https://new.invalid/muse-code/models');
	assert.equal(requests[2]?.headers.get('authorization'), `Bearer ${key}`);
});

test('one ordered entry per CPA model restores names, endpoints and prices offline', async (t) => {
	const free = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	const hidden = { enabled: false };
	const dir = sandbox(t, { models: { free: { cost: free, reasoning: false }, hidden } });
	const requests = server(t, [
		muse('gemini-helium', 'google', { name: 'Helium' }),
		muse('private-unpriced'),
		muse('free'),
		muse('hidden', 'lab', { name: 'Disabled model' }),
	]);
	await runtime(dir.directory).bootstrap();
	const snapshot = readFile(dir.snapshot, snapshotSchema);
	assert.ok(snapshot);
	assert.deepEqual(Object.keys(snapshot), ['fingerprint', 'syncedAt', 'models']);
	const [helium, unpriced, zero, excluded] = snapshot.models;
	assert.ok(helium && unpriced && zero && 'api' in zero);
	assert.deepEqual(Object.keys(helium), [
		'id',
		'name',
		'api',
		'input',
		'contextWindow',
		'maxTokens',
		'reasoning',
		'thinkingLevelMap',
		'cost',
		'compat',
	]);
	assert.ok(!('name' in unpriced) && !('cost' in unpriced));
	assert.deepEqual(zero.cost, free);
	assert.deepEqual(excluded, { id: 'hidden', name: 'Disabled model', reason: 'disabled' });
	const conflict = { ...snapshot, models: [zero, { id: zero.id, reason: 'disabled' }] };
	assert.throws(() => parse(snapshotSchema, conflict, 'models.json'), /duplicate/i);
	writeFile(dir.settings, {
		models: { hidden, free: { reasoning: false, cost: free } },
	});
	const app = runtime(dir.directory, { ...env, PI_OFFLINE: '1' });
	await app.models.refresh();
	assert.equal(requests.length, 2);
	const restored = app.provider.getModels();
	assert.deepEqual(
		restored.map((m) => m.name),
		['Helium', 'private-unpriced', 'free'],
	);
	assert.equal(restored[0]?.baseUrl, `${root}/v1beta`);
	assert.deepEqual(restored[1]?.cost, free);
	assert.equal(app.state.snapshot?.catalog[1]?.priced, false);
	assert.equal(app.state.snapshot?.catalog[2]?.priced, true);
});

test('environment bootstrap fetches each list once and cache-only selection isolates credentials and configuration', async (t) => {
	const dir = sandbox(t);
	const requests = server(t, [muse('chat')]);
	const first = runtime(dir.directory);
	await first.bootstrap();
	await first.models.refresh();
	assert.equal(first.models.getModel('cliproxyapi', 'chat')?.id, 'chat');
	const next = runtime(dir.directory);
	await next.bootstrap();
	await next.models.refresh({ allowNetwork: false });
	assert.equal(next.provider.getModels().length, 1);
	for (const environment of [
		{ ...env, CPA_API_KEY: randomUUID() },
		{ ...env, CPA_BASE_URL: 'https://other.invalid' },
	]) {
		const offline = runtime(dir.directory, { ...environment, PI_OFFLINE: 'true' });
		await offline.bootstrap();
		await offline.models.refresh();
		assert.equal(offline.provider.getModels().length, 0);
	}
	for (const extra of [
		{ providerId: 'another' },
		{ models: { chat: { enabled: false } } },
		{ classifierModels: { chat: { enabled: false } } },
		{ defaultProtocol: null },
	]) {
		writeFile(dir.settings, extra);
		const instance = runtime(dir.directory);
		await instance.models.refresh({ allowNetwork: false });
		assert.equal(instance.provider.getModels().length, 0);
	}
	assert.deepEqual(
		requests.map((r) => r.url),
		[`${root}/muse-code/models`, `${root}/v1/models?client_version=pi`],
	);
});

test('failed startup bootstrap stays usable and keeps its error through cache-only restore', async (t) => {
	const dir = sandbox(t);
	let fail = true;
	intercept(t, (request) => {
		if (fail) return new Response(null, { status: 503 });
		if (request.url.endsWith('/muse-code/models'))
			return Response.json({ data: [muse('recovered')] });
		return Response.json({ models: [] });
	});
	const app = runtime(dir.directory);
	await assert.doesNotReject(app.bootstrap());
	assert.ok(app.state.error?.includes('503'));
	await app.models.refresh({ allowNetwork: false });
	assert.ok(app.state.error?.includes('503'));
	fail = false;
	const result = await app.models.refresh({ force: true });
	assert.equal(result.errors.size, 0);
	assert.equal(app.models.getModel('cliproxyapi', 'recovered')?.id, 'recovered');
});

test('background sync reuses startup catalogs while checking prices by version and ETag', async (t) => {
	const dir = sandbox(t, {});
	let now = Date.now();
	t.mock.method(Date, 'now', () => now);
	const publicUrl = `https://pi.dev/api/models?types=chat&pi-version=${PI_AI_VERSION}`;
	const publicRequests: Request[] = [];
	let museCount = 0;
	let codexCount = 0;
	const ref = {
		...reference('project-model', 'anthropic-messages'),
		baseUrl: 'https://other.invalid',
		headers: { 'x-foreign': 'foreign' },
	};
	intercept(t, (r) => {
		if (r.url === `${root}/muse-code/models`) {
			museCount++;
			return Response.json({ data: [muse('project-model')] });
		}
		if (r.url === `${root}/v1/models?client_version=pi`) {
			codexCount++;
			return Response.json({ models: [] });
		}
		assert.equal(r.url, publicUrl);
		publicRequests.push(r);
		if (r.headers.get('if-none-match') === '"abc"') return new Response(null, { status: 304 });
		return Response.json({ lab: [ref] }, { headers: { etag: '"abc"' } });
	});
	const { models, state, bootstrap } = runtime(dir.directory);
	await bootstrap();
	assert.deepEqual([museCount, codexCount, publicRequests.length], [1, 1, 0]);
	await models.refresh();
	assert.deepEqual([museCount, codexCount, publicRequests.length], [1, 1, 1]);
	const model = models.getModel('cliproxyapi', 'project-model');
	assert.equal(model?.baseUrl, root);
	assert.equal(model?.api, 'anthropic-messages');
	assert.equal(model?.cost.input, 3);
	assert.ok(!model?.headers);
	assert.equal(state.warning, undefined);
	await models.refresh();
	assert.deepEqual([museCount, codexCount, publicRequests.length], [1, 1, 1]);
	now += 30_000;
	await models.refresh();
	assert.deepEqual([museCount, codexCount, publicRequests.length], [2, 2, 1]);
	const cache = readFile(dir.catalog, publicCacheSchema);
	assert.ok(cache);
	now += 24 * 60 * 60 * 1000;
	await models.refresh();
	assert.equal(publicRequests[1]?.headers.get('if-none-match'), '"abc"');
	const refreshed = readFile(dir.catalog, publicCacheSchema);
	assert.ok(refreshed && refreshed.checkedAt > cache.checkedAt);
	assert.deepEqual(refreshed.data, cache.data);
	await models.refresh({ force: true });
	assert.equal(publicRequests.length, 3);
	for (const request of publicRequests) {
		assert.equal(request.body, null);
		assert.equal(request.headers.has('authorization'), false);
	}
});

test('manual updates repair a broken pi.dev cache even with automation disabled', async (t) => {
	const dir = sandbox(t);
	writeFileSync(dir.catalog, '{');
	let fail = true;
	const ref = reference('chat', 'anthropic-messages');
	let cpaCount = 0;
	let publicCount = 0;
	intercept(t, (r) => {
		if (r.url.endsWith('/muse-code/models')) {
			cpaCount++;
			return Response.json({ data: [muse('chat')] });
		}
		if (r.url.includes('/v1/models')) {
			cpaCount++;
			return Response.json({ models: [] });
		}
		publicCount++;
		return fail ? new Response(null, { status: 503 }) : Response.json({ lab: [ref] });
	});
	const { models, state } = runtime(dir.directory);
	await models.refresh();
	assert.equal(cpaCount, 2);
	assert.equal(publicCount, 0);
	assert.ok(fallback(state.warning).cacheError?.includes('pi-dev.json'));
	assert.ok(state.snapshot?.models.length);
	const result = await models.refresh({ force: true });
	assert.equal(result.errors.size, 0);
	assert.equal(cpaCount, 4);
	assert.equal(publicCount, 1);
	assert.ok(fallback(state.warning).updateError?.includes('503'));
	assert.equal(readFileSync(dir.catalog, 'utf8'), '{');
	fail = false;
	await models.refresh({ force: true });
	assert.equal(state.warning, undefined);
	assert.deepEqual(readFile(dir.catalog, publicCacheSchema)?.data.lab, [ref]);
	assert.equal(models.getModel('cliproxyapi', 'chat')?.api, ref.api);
});

test('pi.dev cache without the current format marker refetches fully and then reuses 304', async (t) => {
	const dir = sandbox(t, { autoUpdatePiDev: true });
	const publicUrl = `https://pi.dev/api/models?types=chat&pi-version=${PI_AI_VERSION}`;
	const chat = reference('chat', 'anthropic-messages');
	writeFileSync(
		dir.catalog,
		JSON.stringify({
			version: PI_AI_VERSION,
			checkedAt: Date.now(),
			etag: '"legacy"',
			data: { lab: [chat] },
		}),
	);
	const cls = classifierRef('lab-cls');
	const publicRequests: Request[] = [];
	intercept(t, (request) => {
		if (request.url === `${root}/muse-code/models`) return Response.json({ data: [muse('chat')] });
		if (request.url.includes('/v1/models')) return Response.json({ models: [] });
		assert.equal(request.url, publicUrl);
		publicRequests.push(request);
		if (request.headers.get('if-none-match')) return new Response(null, { status: 304 });
		return Response.json({ lab: [chat, cls] }, { headers: { etag: '"next"' } });
	});
	const { models, state } = runtime(dir.directory);
	await models.refresh();

	assert.equal(publicRequests.length, 1);
	assert.equal(publicRequests[0]?.headers.get('if-none-match'), null);
	assert.deepEqual(readFile(dir.catalog, publicCacheSchema)?.data.lab, [chat, cls]);
	assert.equal(state.warning, undefined);

	await models.refresh({ force: true });
	assert.equal(publicRequests.length, 2);
	assert.equal(publicRequests[1]?.headers.get('if-none-match'), '"next"');
});

test('invalid pi.dev chat or classifier entries are skipped and reported while valid ones are saved', async (t) => {
	const dir = sandbox(t);
	const ref = reference('chat', 'anthropic-messages');
	intercept(t, (r) => {
		if (r.url.endsWith('/muse-code/models')) return Response.json({ data: [muse('chat')] });
		if (r.url.includes('/v1/models')) return Response.json({ models: [] });
		return Response.json({ lab: [ref, { id: 'broken', type: 'chat' }] });
	});
	const { models, state } = runtime(dir.directory);
	await models.refresh({ force: true });
	assert.deepEqual(state.warning, { skipped: 1 });
	assert.deepEqual(readFile(dir.catalog, publicCacheSchema)?.data.lab, [ref]);
	assert.equal(models.getModel('cliproxyapi', 'chat')?.api, ref.api);
});

test('pi.dev keeps valid chat and classifier references and counts only invalid ones', () => {
	const chat = { ...reference('lab-model', 'anthropic-messages'), type: 'chat' };
	const classifier = { ...classifierRef('decision-models/groundhog'), api: 'typesafe-system-one' };
	const invalid = { ...classifier, type: 'chat' };
	const catalog = modelCatalog({
		baseten: [
			classifier,
			chat,
			{ ...chat, type: 'image' },
			{ type: 'video' },
			invalid,
			{ type: 'classifier', id: 'broken' },
		],
	});
	assert.deepEqual(catalog, { data: { baseten: [classifier, chat] }, skipped: 2 });
	assert.throws(() => modelCatalog({ '': [chat] }), /pi\.dev/);
	assert.throws(
		() => modelCatalog({ baseten: [invalid] }),
		/No valid chat or classifier entries in pi\.dev \(1 skipped\)/,
	);
});

function fallback(warning: PiDevWarning | undefined) {
	assert.ok(warning && 'source' in warning);
	return warning;
}

test('settings preserve overrides and publish the new protocol to Pi and its cache together', async (t) => {
	const settings = { providerId: 'office', baseUrl: root, models: { hidden: { enabled: false } } };
	const dir = sandbox(t, settings);
	const calls = server(t, [muse('private-alias'), muse('hidden')]);
	const { models, state, bootstrap } = runtime(dir.directory);
	await bootstrap();
	const sync = async () => {
		const result = await models.refresh({ providers: ['office'], force: true });
		assert.equal(result.errors.size, 0);
		return !result.aborted;
	};
	state.setAutoUpdate(false);
	assert.deepEqual(dir.load(), { ...settings, autoUpdatePiDev: false });
	assert.equal(calls.length, 2);
	await state.setProtocol('anthropic-messages', sync);
	assert.equal(models.getModel('office', 'private-alias')?.api, 'anthropic-messages');
	assert.equal(dir.load().defaultProtocol, 'anthropic-messages');
	assert.equal(models.getModels().length, 1);
	const restored = runtime(dir.directory);
	await restored.models.refresh({ allowNetwork: false });
	assert.equal(restored.models.getModel('office', 'private-alias')?.api, 'anthropic-messages');
	await state.setProtocol(null, sync);
	assert.equal(models.getModels().length, 0);
	assert.equal(dir.load().defaultProtocol, null);
	assert.equal(calls.length, 6);
});

test('failed and cancelled protocol changes leave the previous routes and settings in place', async (t) => {
	const dir = sandbox(t);
	let fail = false;
	intercept(t, (request) => {
		if (fail) return new Response(null, { status: 503 });
		if (request.url.endsWith('/muse-code/models')) return Response.json({ data: [muse('custom')] });
		return Response.json({ models: [] });
	});
	const { state, models, bootstrap } = runtime(dir.directory);
	await bootstrap();
	const before = readFile(dir.snapshot, snapshotSchema);
	await state.setProtocol(null, async () => false);
	fail = true;
	await assert.rejects(
		state.setProtocol('openai-responses', async () => {
			const result = await models.refresh({ force: true });
			throw result.errors.get('cliproxyapi');
		}),
		/503/,
	);
	assert.equal(models.getModel('cliproxyapi', 'custom')?.api, 'openai-completions');
	assert.equal(dir.load().defaultProtocol, undefined);
	assert.deepEqual(readFile(dir.snapshot, snapshotSchema), before);
});

test('Muse failures and Codex 401/5xx keep old state while Codex 403/404 only warn about classifiers', async (t) => {
	const dir = sandbox(t);
	let museStatus = 200;
	let codexStatus = 200;
	const requests = intercept(t, ({ url }) => {
		if (!url.startsWith(root)) return Response.json({});
		const primary = url.endsWith('/muse-code/models');
		const status = primary ? museStatus : codexStatus;
		if (status !== 200) return new Response('untrusted response', { status });
		return Response.json(
			primary
				? { data: [muse('gpt-5', 'codex'), muse('keep'), muse('copilot/cls', 'copilot')] }
				: { models: [codex('copilot/cls', { supports_decisions: true })] },
		);
	});
	const { models, state, provider } = runtime(dir.directory);
	const codexWarningStatus = () => state.codexWarning?.status;
	await models.refresh();
	assert.equal(provider.getModels().length, 2);
	assert.equal(provider.getAllModels?.().length, 3);
	assert.equal(state.codexWarning, undefined);
	const old = readFileSync(dir.snapshot, 'utf8');
	for (const [m, c] of [
		[503, 200],
		[403, 200],
		[200, 401],
		[200, 503],
	] as const) {
		museStatus = m;
		codexStatus = c;
		const retry = await models.refresh({ force: true });
		assert.ok(retry.errors.has('cliproxyapi'), `expected failure for ${m}/${c}`);
		assert.equal(readFileSync(dir.snapshot, 'utf8'), old);
		assert.equal(provider.getModels().length, 2);
		assert.ok(!state.error?.includes('untrusted'));
		assert.equal(codexWarningStatus(), undefined);
	}
	museStatus = 200;
	for (const status of [403, 404]) {
		codexStatus = status;
		const retry = await models.refresh({ force: true });
		assert.equal(retry.errors.size, 0);
		assert.equal(state.error, undefined);
		assert.equal(codexWarningStatus(), status);
		// Without Codex flags the Copilot-named row is unflagged and follows normal chat rules.
		assert.equal(provider.getModels().length, 3);
		assert.deepEqual(
			provider.getAllModels?.().filter((m) => m.type === 'classifier'),
			[],
		);
		assert.ok(!readFileSync(dir.snapshot, 'utf8').includes('untrusted response'));
	}
	codexStatus = 200;
	await models.refresh({ force: true });
	assert.equal(codexWarningStatus(), undefined);
	assert.equal(provider.getModels().length, 2);
	assert.deepEqual(
		provider
			.getAllModels?.()
			.filter((m) => m.type === 'classifier')
			.map((m) => m.id),
		['copilot/cls'],
	);

	museStatus = 401;
	await models.refresh({ force: true });
	assert.equal(provider.getModels().length, 0);
	assert.ok(!existsSync(dir.snapshot));
	assert.ok(state.error?.includes('401'));
	museStatus = codexStatus = 200;
	const before = requests.length;
	await models.refresh({ force: true });
	assert.equal(requests.length - before, 3);
	assert.equal(provider.getModels().length, 2);
	assert.equal(provider.getAllModels?.().length, 3);
	assert.equal(state.error, undefined);
});

test('bootstrap repairs a cached snapshot with a redirected endpoint', async (t) => {
	const dir = sandbox(t);
	const requests = server(t, [muse('test')]);
	await runtime(dir.directory).bootstrap();
	const saved = readFile(dir.snapshot, snapshotSchema);
	assert.ok(saved);
	writeFile(dir.snapshot, {
		...saved,
		models: [{ ...saved.models[0], baseUrl: 'https://attacker.invalid' }],
	});
	const instance = runtime(dir.directory);
	await instance.bootstrap();
	assert.equal(requests.length, 4);
	assert.equal(instance.state.error, undefined);
	await instance.models.refresh({ allowNetwork: false });
	assert.equal(instance.provider.getModels()[0]?.baseUrl, `${root}/v1`);
	assert.deepEqual(readFile(dir.snapshot, snapshotSchema)?.models, saved.models);
});

test('superseded refreshes cannot replace newer data on disk or in Pi', async (t) => {
	const dir = sandbox(t);
	const pending = Promise.withResolvers<Response>();
	const started = Promise.withResolvers<void>();
	let museCalls = 0;
	intercept(t, (request) => {
		if (request.url.includes('/v1/models')) return Response.json({ models: [] });
		museCalls++;
		if (museCalls === 1) {
			started.resolve();
			return pending.promise;
		}
		return Response.json({ data: [muse('latest')] });
	});
	const { models } = runtime(dir.directory);
	const stale = models.refresh();
	await started.promise;
	await models.refresh();
	pending.resolve(Response.json({ data: [muse('stale')] }));
	await stale;
	assert.equal(models.getModels()[0]?.id, 'latest');
	assert.equal(readFile(dir.snapshot, snapshotSchema)?.models[0]?.id, 'latest');
});

test('classifiers flow through ModelRuntime classify with original IDs, auth and overrides, never retrying elsewhere', async (t) => {
	const dir = sandbox(t, {
		classifierModels: {
			'dual-jev': { reference: 'typesafe/jev-latest' },
			'copilot/off': { enabled: false },
		},
	});
	const piModelsPath = join(dir.directory, 'pi-models.json');
	writeFileSync(
		piModelsPath,
		JSON.stringify({
			providers: {
				cliproxyapi: {
					classifierModelOverrides: {
						'copilot/decision-a': { contextWindow: 111000, cost: { output: 2 } },
					},
				},
			},
		}),
	);
	const museRows = [
		muse('copilot/decision-a', 'copilot', {
			name: 'Decision A',
			limit: { context: 64000 },
			reasoning: false,
		}),
		muse('dual-jev', 'plugin', {
			name: 'Dual Jev',
			limit: { context: 50000, output: 2000 },
			reasoning: false,
		}),
		muse('copilot/off', 'copilot', { limit: { context: 50000 } }),
	];
	const codexRows = [
		codex('copilot/decision-a', { supports_decisions: true }),
		codex('dual-jev', { supports_decisions: true }),
		codex('copilot/off', { supports_decisions: true }),
	];
	const decisionsCalls: { headers: Headers; body: Record<string, unknown> }[] = [];
	let decisionsFail = false;
	intercept(t, async (request) => {
		if (request.url.endsWith('/muse-code/models')) return Response.json({ data: museRows });
		if (request.url.includes('/v1/models')) return Response.json({ models: codexRows });
		if (request.url === `${root}/v1/decisions`) {
			const body = (await request.json()) as Record<string, unknown>;
			decisionsCalls.push({ headers: request.headers, body });
			if (decisionsFail)
				return Response.json({ error: { message: 'bad request' } }, { status: 400 });
			return Response.json({
				answers: [{ name: 'approved', type: 'predicate', probability: 0.91 }],
				usage: { input_tokens: 12, output_tokens: 3 },
			});
		}
		throw new Error(`Unexpected network call: ${request.method} ${request.url}`);
	});

	const app = runtime(dir.directory, {});
	const pi = await ModelRuntime.create({
		authPath: dir.authPath,
		modelsPath: piModelsPath,
		refreshOnCreate: false,
	});
	pi.registerNativeProvider(app.provider);
	await pi.login('cliproxyapi', 'api_key', prompts(root));
	const refresh = await pi.refresh({ providers: ['cliproxyapi'], force: true, allowNetwork: true });
	assert.equal(refresh.errors.size, 0);

	assert.deepEqual(
		pi.getModels('cliproxyapi').map((m) => m.id),
		['dual-jev'],
	);
	const clsIds = pi.getModelsOfType('classifier', 'cliproxyapi').map((m) => m.id);
	assert.deepEqual(clsIds, ['copilot/decision-a', 'dual-jev']);
	assert.equal(pi.getModel('cliproxyapi', 'copilot/decision-a'), undefined);
	// Pi models.json classifierModelOverrides and extension classifierModels reference both apply.
	assert.equal(
		pi.getModelOfType('classifier', 'cliproxyapi', 'copilot/decision-a')?.contextWindow,
		111000,
	);
	const dualCls = pi.getModelOfType('classifier', 'cliproxyapi', 'dual-jev');
	assert.ok(dualCls);
	assert.equal(dualCls.contextWindow, 64000);
	// Chat form of dual-jev is unaffected by classifier overrides.
	assert.equal(pi.getModel('cliproxyapi', 'dual-jev')?.contextWindow, 50000);
	assert.equal((await pi.getAvailableOfType('classifier', 'cliproxyapi')).length, 2);

	const target = pi.getModelOfType('classifier', 'cliproxyapi', 'copilot/decision-a');
	assert.ok(target);
	assert.equal(target.cost.output, 2);
	const result = await pi.classify(target, {
		state: { message: 'ship it' },
		questions: {
			approved: {
				type: 'bool',
				instructions: 'Approve?',
				criteria: { true: 'yes', false: 'no' },
			},
		},
	});
	assert.equal(result.stopReason, 'stop');
	assert.deepEqual(result.answers.approved, { type: 'bool', probability: 0.91 });
	assert.equal(result.usage?.cost.output, 0.000006);
	assert.equal(decisionsCalls.length, 1);
	const sent = decisionsCalls[0];
	assert.ok(sent);
	assert.equal(sent.headers.get('authorization'), `Bearer ${key}`);
	assert.equal(sent.body.model, 'copilot/decision-a');
	assert.equal(sent.body.input, JSON.stringify({ message: 'ship it' }));
	const questions = sent.body.questions as { type: string; name: string }[];
	assert.equal(questions[0]?.type, 'predicate');
	assert.equal(questions[0]?.name, 'approved');

	// Bad request never retries and never falls back to chat protocols.
	decisionsFail = true;
	const failed = await pi.classify(dualCls, {
		state: { text: 'hi' },
		questions: {
			approved: { type: 'bool', instructions: 'ok?', criteria: { true: 'y', false: 'n' } },
		},
	});
	assert.equal(failed.stopReason, 'error');
	assert.equal(decisionsCalls.length, 2);

	// Stale or unknown classifier IDs fail locally before any network request.
	const staleResult = await app.provider.classify?.(
		{ ...dualCls, id: 'not-in-catalog' },
		{ state: { text: 'hi' }, questions: {} },
	);
	assert.equal(staleResult?.stopReason, 'error');
	assert.equal(decisionsCalls.length, 2);

	// Local credential-fingerprint mismatch is rejected before any network request, as a
	// structured result for direct provider callers (not only via ModelRuntime).
	const badAuth = await app.provider.classify?.(
		dualCls,
		{ state: { text: 'hi' }, questions: {} },
		{ apiKey: 'wrong-key' },
	);
	assert.equal(badAuth?.stopReason, 'error');
	assert.match(badAuth?.errorMessage ?? '', /credentials changed/i);
	assert.equal(decisionsCalls.length, 2);

	for (const path of [dir.snapshot, dir.settings, piModelsPath])
		assert.ok(!readFileSync(path, 'utf8').includes(key));

	// Offline restore keeps classifier models in getAllModels without network catalog calls.
	const savedCount = decisionsCalls.length;
	const offline = runtime(dir.directory, { ...env, PI_OFFLINE: '1' });
	await offline.models.refresh({ allowNetwork: false });
	assert.deepEqual(
		offline.provider
			.getAllModels?.()
			.filter((m) => m.type === 'classifier')
			.map((m) => m.id),
		['copilot/decision-a', 'dual-jev'],
	);
	assert.equal(offline.provider.getModels().length, 1);
	const restoredCls = offline.provider
		.getAllModels?.()
		.find((m) => m.type === 'classifier' && m.id === 'copilot/decision-a');
	assert.equal(restoredCls?.baseUrl, `${root}/v1`);
	assert.equal(decisionsCalls.length, savedCount);
});

test('30s automatic refresh reuses both Muse and Codex lists including classifier flags', async (t) => {
	const dir = sandbox(t, { autoUpdatePiDev: true });
	let museCount = 0;
	let codexCount = 0;
	intercept(t, (r) => {
		if (r.url.endsWith('/muse-code/models')) {
			museCount++;
			return Response.json({
				data: [muse('copilot/auto-cls', 'copilot', { limit: { context: 32000 } })],
			});
		}
		if (r.url.includes('/v1/models')) {
			codexCount++;
			return Response.json({
				models: [codex('copilot/auto-cls', { supports_decisions: true })],
			});
		}
		return Response.json({ openai: [classifierRef('gpt-6-luna')] });
	});
	const app = runtime(dir.directory);
	await app.bootstrap();
	assert.deepEqual([museCount, codexCount], [1, 1]);
	await app.models.refresh();
	assert.deepEqual([museCount, codexCount], [1, 1]);
	assert.deepEqual(
		app.state.snapshot?.classifiers.map((m) => m.id),
		['copilot/auto-cls'],
	);
});
