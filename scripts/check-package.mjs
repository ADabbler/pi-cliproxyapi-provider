import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmdirSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { json } from 'node:stream/consumers';
import { promisify } from 'node:util';
import { key, muse } from '../test/fixtures.ts';

const run = promisify(execFile);
const stage = mkdtempSync(join(tmpdir(), 'pi-cpa-package-'));
const agent = join(stage, 'agent');
const plugin = join(agent, 'pi-cliproxyapi-provider');
const cli = resolve('node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js');
const calls = [];
const mock = createServer(async (req, res) => {
	calls.push(req.url);
	if (req.headers.authorization !== `Bearer ${key}`) return res.writeHead(401).end();
	if (req.url === '/muse-code/models') {
		return res.writeHead(200, { 'Content-Type': 'application/json' }).end(
			JSON.stringify({
				data: [
					muse('local-smoke', 'mock', { reasoning: false }),
					muse('local-decision', 'copilot', { reasoning: false }),
				],
			}),
		);
	}
	if (req.url === '/v1/models?client_version=pi') {
		return res
			.writeHead(200, { 'Content-Type': 'application/json' })
			.end(JSON.stringify({ models: [{ slug: 'local-decision', supports_decisions: true }] }));
	}
	if (req.url === '/v1/decisions' && req.method === 'POST') {
		const body = await json(req);
		if (body.model !== 'local-decision' || !Array.isArray(body.questions))
			return res.writeHead(400).end();
		return res.writeHead(200, { 'Content-Type': 'application/json' }).end(
			JSON.stringify({
				answers: [{ name: 'ok', type: 'predicate', probability: 0.99 }],
				usage: { input_tokens: 5, output_tokens: 2 },
			}),
		);
	}
	if (req.url === '/v1/chat/completions' && (await json(req)).model === 'local-smoke') {
		const chunk = {
			choices: [{ index: 0, delta: { content: 'package-ok' }, finish_reason: 'stop' }],
		};
		return res
			.writeHead(200, { 'Content-Type': 'text/event-stream' })
			.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
	}
	res.writeHead(400).end();
});

let tarball;
const extracted = [];
const probePath = join(stage, 'probe.mjs');
const probeOut = join(stage, 'probe-out.json');
writeFileSync(
	probePath,
	`import { writeFileSync } from 'node:fs';
export default function (pi) {
	pi.on('session_start', async (_event, ctx) => {
		try {
			await ctx.modelRegistry.refresh({ providers: ['cliproxyapi'], allowNetwork: false });
			const model = ctx.modelRegistry.getModelOfType('classifier', 'cliproxyapi', 'local-decision');
			const result = await ctx.modelRegistry.classify(model, {
				state: { text: 'ping' },
				questions: { ok: { type: 'bool', instructions: 'ok?', criteria: { true: 'y', false: 'n' } } },
			});
			writeFileSync(process.env.PROBE_OUT, JSON.stringify({ result }));
		} catch (error) {
			writeFileSync(process.env.PROBE_OUT, JSON.stringify({ error: String(error?.message ?? error) }));
		}
	});
}
`,
);
try {
	const { stdout } = await run(process.execPath, [
		process.env.npm_execpath,
		'pack',
		'--ignore-scripts',
		'--json',
		'--pack-destination',
		stage,
	]);
	const [metadata] = Object.values(JSON.parse(stdout));
	tarball = join(stage, metadata.filename);
	const files = metadata.files.map((file) => file.path);
	for (const path of files) {
		assert.match(
			path,
			/^(?:src\/[\w-]+\.ts|package\.json|LICENSE|README(?:\.zh-CN)?\.md|docs\/design\.md)$/,
		);
	}
	for (const path of ['src/index.ts', 'README.md', 'README.zh-CN.md', 'LICENSE', 'docs/design.md'])
		assert.ok(files.includes(path), path);
	extracted.push(...files.map((path) => join(stage, 'package', path)));
	await run('tar', ['-xzf', tarball, '-C', stage]);
	mkdirSync(plugin, { recursive: true });
	mock.listen(0, '127.0.0.1');
	await once(mock, 'listening');
	const env = {
		PATH: process.env.PATH,
		SystemRoot: process.env.SystemRoot,
		HOME: stage,
		USERPROFILE: stage,
		PI_CODING_AGENT_DIR: agent,
		CPA_BASE_URL: `http://127.0.0.1:${mock.address().port}`,
		CPA_API_KEY: key,
		PROBE_OUT: probeOut,
		NO_COLOR: '1',
		PI_SKIP_VERSION_CHECK: '1',
		NODE_DISABLE_COMPILE_CACHE: '1',
		JITI_FS_CACHE: 'false',
	};
	const pi = async (...args) => {
		const pending = run(
			process.execPath,
			[cli, '--no-session', '--no-extensions', '-e', join(stage, 'package'), ...args],
			{ cwd: stage, env, timeout: 20000 },
		);
		pending.child.stdin.end();
		const { stdout, stderr } = await pending;
		assert.ok(!(stdout + stderr).includes(key));
		return stdout;
	};
	const listed = await pi('--list-models', 'cliproxyapi');
	assert.ok(listed.includes('local-smoke'));
	assert.ok(!listed.includes('local-decision'));
	assert.match(
		await pi(
			'--offline',
			'-p',
			'--no-tools',
			'--model',
			'cliproxyapi/local-smoke',
			'hello',
			'-e',
			probePath,
		),
		/package-ok/,
	);
	const probe = JSON.parse(readFileSync(probeOut, 'utf8'));
	assert.equal(probe.result?.stopReason, 'stop', JSON.stringify(probe));
	assert.equal(probe.result?.answers?.ok?.probability, 0.99, JSON.stringify(probe));
	assert.deepEqual(calls, [
		'/muse-code/models',
		'/v1/models?client_version=pi',
		'/v1/decisions',
		'/v1/chat/completions',
	]);
	if (process.env.PACK_OUTPUT) copyFileSync(tarball, process.env.PACK_OUTPUT);
	console.log(
		`${metadata.filename} · ${files.length} files · isolated Pi discovery, chat and classify passed`,
	);
} finally {
	mock.close();
	mock.closeAllConnections();
	for (const file of [
		...extracted,
		tarball,
		join(plugin, 'models.json'),
		join(agent, 'auth.json'),
		join(agent, 'models-store.json'),
		probePath,
		probeOut,
	]) {
		if (file && existsSync(file)) unlinkSync(file);
	}
	for (const dir of [
		plugin,
		agent,
		join(stage, 'package/src'),
		join(stage, 'package/docs'),
		join(stage, 'package'),
		stage,
	]) {
		if (existsSync(dir)) rmdirSync(dir);
	}
}
