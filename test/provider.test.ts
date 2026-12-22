import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { type AuthInteraction, PI_AI_VERSION } from '@earendil-works/pi-ai';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { readFile, writeFile } from '../src/config.ts';
import type { PiDevWarning } from '../src/discovery.ts';
import { chatCatalog, parse, publicCacheSchema, snapshotSchema } from '../src/schema.ts';
import {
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
	const requests = intercept(t, () => Response.json({ data: [muse('test')] }));
	const first = runtime(dir.directory, {
		CPA_BASE_URL: 'https://unused.invalid',
		CPA_API_KEY: randomUUID(),
	});
	await first.models.login('cliproxyapi', 'api_key', prompts(root));
	await first.models.refresh();
	assert.equal(requests[0]?.url, `${root}/muse-code/models`);
	writeFile(dir.settings, { ...dir.load(), baseUrl: 'https://new.invalid' });
	const other = runtime(dir.directory, env, first.credentials);
	await other.models.refresh({ allowNetwork: false });
	assert.equal(other.provider.getModels().length, 0);
	await other.models.refresh();
	assert.equal(requests.length, 2);
	assert.equal(requests[1]?.url, 'https://new.invalid/muse-code/models');
	assert.equal(requests[1]?.headers.get('authorization'), `Bearer ${key}`);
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
	assert.equal(requests.length, 1);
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

test('environment bootstrap fetches once and cache-only selection isolates credentials and configuration', async (t) => {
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
		{ defaultProtocol: null },
	]) {
		writeFile(dir.settings, extra);
		const instance = runtime(dir.directory);
		await instance.models.refresh({ allowNetwork: false });
		assert.equal(instance.provider.getModels().length, 0);
	}
	assert.equal(requests.length, 1);
});

test('failed startup bootstrap stays usable and keeps its error through cache-only restore', async (t) => {
	const dir = sandbox(t);
	let fail = true;
	intercept(t, () =>
		fail ? new Response(null, { status: 503 }) : Response.json({ data: [muse('recovered')] }),
	);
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

test('background sync reuses startup models while checking prices by version and ETag', async (t) => {
	const dir = sandbox(t, {});
	let now = Date.now();
	t.mock.method(Date, 'now', () => now);
	const publicUrl = `https://pi.dev/api/models?types=chat&pi-version=${PI_AI_VERSION}`;
	const publicRequests: Request[] = [];
	const ref = {
		...reference('project-model', 'anthropic-messages'),
		baseUrl: 'https://other.invalid',
		headers: { 'x-foreign': 'foreign' },
	};
	const requests = intercept(t, (r) => {
		if (r.url === `${root}/muse-code/models`)
			return Response.json({ data: [muse('project-model')] });
		assert.equal(r.url, publicUrl);
		publicRequests.push(r);
		if (r.headers.get('if-none-match') === '"abc"') return new Response(null, { status: 304 });
		return Response.json({ lab: [ref] }, { headers: { etag: '"abc"' } });
	});
	const { models, state, bootstrap } = runtime(dir.directory);
	await bootstrap();
	assert.equal(publicRequests.length, 0);
	await models.refresh();
	assert.equal(publicRequests.length, 1);
	const model = models.getModel('cliproxyapi', 'project-model');
	assert.equal(model?.baseUrl, root);
	assert.equal(model?.api, 'anthropic-messages');
	assert.equal(model?.cost.input, 3);
	assert.ok(!model?.headers);
	assert.equal(state.warning, undefined);
	await models.refresh();
	assert.equal(requests.length, 2);
	now += 30_000;
	await models.refresh();
	assert.equal(requests.length, 3);
	assert.equal(publicRequests.length, 1);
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
	const requests = intercept(t, (r) => {
		if (r.url.startsWith(root)) return Response.json({ data: [muse('chat')] });
		return fail ? new Response(null, { status: 503 }) : Response.json({ lab: [ref] });
	});
	const { models, state } = runtime(dir.directory);
	await models.refresh();
	assert.equal(requests.length, 1);
	assert.ok(fallback(state.warning).cacheError?.includes('pi-dev.json'));
	assert.ok(state.snapshot?.models.length);
	const result = await models.refresh({ force: true });
	assert.equal(result.errors.size, 0);
	assert.equal(requests.length, 3);
	assert.ok(fallback(state.warning).updateError?.includes('503'));
	assert.equal(readFileSync(dir.catalog, 'utf8'), '{');
	fail = false;
	await models.refresh({ force: true });
	assert.equal(state.warning, undefined);
	assert.deepEqual(readFile(dir.catalog, publicCacheSchema)?.data.lab, [ref]);
	assert.equal(models.getModel('cliproxyapi', 'chat')?.api, ref.api);
});

test('invalid pi.dev chat entries are skipped and reported while valid ones are saved', async (t) => {
	const dir = sandbox(t);
	const ref = reference('chat', 'anthropic-messages');
	intercept(t, (r) =>
		r.url.startsWith(root)
			? Response.json({ data: [muse('chat')] })
			: Response.json({ lab: [ref, { id: 'broken', type: 'chat' }] }),
	);
	const { models, state } = runtime(dir.directory);
	await models.refresh({ force: true });
	assert.deepEqual(state.warning, { skipped: 1 });
	assert.deepEqual(readFile(dir.catalog, publicCacheSchema)?.data.lab, [ref]);
	assert.equal(models.getModel('cliproxyapi', 'chat')?.api, ref.api);
});

test('pi.dev keeps valid chat references and counts the entries it skips', () => {
	const chat = { ...reference('lab-model', 'anthropic-messages'), type: 'chat' };
	const classifier = {
		id: 'decision-models/groundhog',
		type: 'classifier',
		api: 'typesafe-system-one',
	};
	const invalid = { ...classifier, type: 'chat' };
	const catalog = chatCatalog({
		baseten: [classifier, { ...chat, type: 'image' }, { type: 'video' }, invalid, chat],
	});
	assert.deepEqual(catalog, { data: { baseten: [chat] }, skipped: 1 });
	assert.throws(() => chatCatalog({ '': [chat] }), /pi\.dev/);
	assert.throws(
		() => chatCatalog({ baseten: [invalid] }),
		/No valid chat entries in pi\.dev \(1 skipped\)/,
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
	assert.equal(calls.length, 1);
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
	assert.equal(calls.length, 3);
});

test('failed and cancelled protocol changes leave the previous routes and settings in place', async (t) => {
	const dir = sandbox(t);
	let fail = false;
	intercept(t, () =>
		fail ? new Response(null, { status: 503 }) : Response.json({ data: [muse('custom')] }),
	);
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

test('only a Muse 401 clears the catalog and a manual retry needs no new login', async (t) => {
	const dir = sandbox(t);
	let museStatus = 200;
	let codexStatus = 200;
	const requests = intercept(t, ({ url }) => {
		if (!url.startsWith(root)) return Response.json({});
		const primary = url.endsWith('/muse-code/models');
		const status = primary ? museStatus : codexStatus;
		if (status !== 200) return new Response('untrusted response', { status });
		return Response.json(
			primary ? { data: [muse('gpt-5', 'codex'), muse('keep')] } : { models: [] },
		);
	});
	const { models, state, provider } = runtime(dir.directory);
	await models.refresh();
	const old = readFileSync(dir.snapshot, 'utf8');
	for ([museStatus, codexStatus] of [
		[503, 200],
		[403, 200],
		[200, 403],
		[200, 401],
	] as const) {
		const retry = await models.refresh({ force: true });
		assert.ok(retry.errors.has('cliproxyapi'));
		assert.equal(readFileSync(dir.snapshot, 'utf8'), old);
		assert.equal(provider.getModels().length, 2);
		assert.ok(!state.error?.includes('untrusted'));
	}
	museStatus = 401;
	await models.refresh();
	assert.equal(provider.getModels().length, 0);
	assert.ok(!existsSync(dir.snapshot));
	assert.ok(state.error?.includes('401'));
	museStatus = codexStatus = 200;
	const before = requests.length;
	await models.refresh({ force: true });
	assert.equal(requests.length - before, 3);
	assert.equal(provider.getModels().length, 2);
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
	assert.equal(requests.length, 2);
	assert.equal(instance.state.error, undefined);
	await instance.models.refresh({ allowNetwork: false });
	assert.equal(instance.provider.getModels()[0]?.baseUrl, `${root}/v1`);
	assert.deepEqual(readFile(dir.snapshot, snapshotSchema)?.models, saved.models);
});

test('superseded refreshes cannot replace newer data on disk or in Pi', async (t) => {
	const dir = sandbox(t);
	const pending = Promise.withResolvers<Response>();
	const started = Promise.withResolvers<void>();
	let calls = 0;
	const requests = intercept(t, () => {
		if (++calls === 1) {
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
	assert.equal(requests[0]?.signal.aborted, true);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(models.getModels()[0]?.id, 'latest');
	assert.equal(readFile(dir.snapshot, snapshotSchema)?.models[0]?.id, 'latest');
});
