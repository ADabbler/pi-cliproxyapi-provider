import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import {
	type ExtensionCommandContext,
	initTheme,
	type Theme,
} from '@earendil-works/pi-coding-agent';
import {
	getKeybindings,
	stripTerminalSequences,
	type TUI,
	visibleWidth,
} from '@earendil-works/pi-tui';
import { catalog, modelAvailability } from '../src/model-view.ts';
import { type PanelAction, panel } from '../src/panel.ts';
import type { State } from '../src/provider.ts';
import type { ConfigFile } from '../src/schema.ts';
import { command, completions } from '../src/ui.ts';
import { codex, intercept, muse, root, runtime, sandbox, server } from './fixtures.ts';

const color = (_name: string, value: string) => value;
const plain = (value: string) => value;
const theme = { fg: color, bg: color, bold: plain, underline: plain } as Theme;
const tui = { terminal: { rows: 26 }, requestRender() {} } as TUI;
const keys = getKeybindings();
const down = '\x1b[B',
	up = '\x1b[A',
	esc = '\x1b',
	enter = '\r';

function rpcContext(messages: { text: string; type?: string }[]) {
	return {
		mode: 'rpc',
		ui: {
			notify(text: string, type?: string) {
				messages.push({ text, type });
			},
		},
	} as ExtensionCommandContext;
}

async function refreshNotices(state: State): Promise<string[]> {
	const current = state.snapshot;
	assert.ok(current);
	const texts: string[] = [];
	await command(state, 'refresh', {
		mode: 'rpc',
		modelRegistry: {
			refresh: async () => {
				state.snapshot = { ...current };
				return { aborted: false, errors: new Map() };
			},
		},
		ui: { notify: (text: string) => texts.push(text) },
	} as unknown as ExtensionCommandContext);
	return texts;
}

async function sample(
	t: TestContext,
	rows = [
		muse('gemini-helium', 'gemini', { name: 'Helium model' }),
		muse('gpt-image-1', 'openai', { name: 'Image generator' }),
		muse('unknown', 'plugin', { limit: {} }),
	],
	codexRows: ReturnType<typeof codex>[] = [],
	config: ConfigFile = { autoUpdatePiDev: false },
) {
	const dir = sandbox(t, config);
	const requests = server(t, rows, codexRows);
	const app = runtime(dir.directory);
	await app.bootstrap();
	return { state: app.state, requests };
}

function openPanel(state: State, width = 80) {
	const actions: (PanelAction | undefined)[] = [];
	const component = panel(state, tui, theme, keys, (action) => actions.push(action));
	component.focused = true;
	function press(...input: string[]) {
		input.forEach(component.handleInput);
		const lines = component.render(width);
		assert.ok(lines.every((line) => visibleWidth(line) <= width));
		return lines.map(stripTerminalSequences).join('\n');
	}
	return { press, actions };
}

test('completion and diagnostics use the local catalog without refreshing it', async (t) => {
	const { state, requests } = await sample(t);
	assert.equal(completions(state, 'show HELIUM model')?.[0]?.value, 'show gemini-helium');
	assert.equal(completions(state, 'show gemini-helium'), null);
	const messages: { text: string; type?: string }[] = [];
	const ctx = rpcContext(messages);
	await command(state, 'status', ctx);
	await command(state, 'show gemini-helium', ctx);
	await command(state, 'show unknown', ctx);
	await command(state, 'show missing', ctx);
	assert.equal(messages[0]?.type, 'info');
	assert.ok(messages[1]?.text.includes('gemini-helium'));
	assert.ok(messages[2]?.text.includes('contextWindow'));
	assert.ok(messages[2]?.text.includes('maxTokens'));
	assert.equal(messages[3]?.type, 'error');
	assert.equal(requests.length, 2);
});

test('narrow panels show sync warnings and keep the selected model when clearing search', async (t) => {
	const { state, requests } = await sample(t);
	state.warning = { updateError: 'HTTP 503', source: 'built-in' };
	const { press, actions } = openPanel(state, 32);
	assert.match(press(), /Status.*pi\.dev/);
	const status = press(down, enter);
	assert.ok(status.includes(new URL(root).hostname));
	assert.ok(status.includes('503'));
	assert.ok(status.includes('built-in'));
	assert.ok(press(esc, 'Helium', enter).includes('gemini-helium'));
	assert.ok(press(esc, esc, up, enter).includes('maxTokens'));
	assert.ok(press(esc, 'image-1', esc, enter).includes('gpt-image-1'));
	press(esc, esc, up, enter);
	assert.deepEqual(actions, ['refresh']);
	assert.equal(requests.length, 2);
});

test('the status page reports skipped pi.dev entries', async (t) => {
	const { state } = await sample(t);
	state.warning = { skipped: 2 };
	const { press } = openPanel(state);
	assert.match(press(down, enter), /Skipped 2 invalid pi\.dev entries/);
});

test('the list abbreviates million-token contexts and details retain the exact limit', async (t) => {
	const limits = [1_000_000, 1_048_576, 1_500_000, 2_097_152, 128_000, 999_499, 999_500];
	const { state } = await sample(
		t,
		limits.map((context, i) =>
			muse(`chat-${i}`, 'community', { limit: { context, output: 8192 } }),
		),
	);
	const { press } = openPanel(state);
	const rows = press(enter)
		.split('\n')
		.filter((line) => line.includes('chat-'));
	assert.deepEqual(
		rows.map((line) => line.trim().split(/\s+/).at(-1)),
		['1M', '1M', '1.5M', '2M', '128K', '999K', '1M'],
	);
	assert.match(press(down, enter), /1,048,576 tokens/);
});

test('paging and searching distinguish models with the same display name', async (t) => {
	const rows = Array.from({ length: 36 }, (_, i) =>
		muse(`team-${i}`, 'community', { name: 'Shared' }),
	);
	const { state } = await sample(t, rows, [], {
		autoUpdatePiDev: false,
		models: Object.fromEntries(rows.slice(19).map((r) => [r.id, { enabled: false }])),
	});
	const { press } = openPanel(state);
	const first = press(enter);
	assert.ok(first.includes('Shared [team-0]'));
	const next = press('\x1b[6~');
	assert.ok(!next.includes('team-0'));
	assert.ok(press('\x1b[5~').includes('team-0'));
	let pages = first;
	for (let i = 0; i < rows.length && !pages.includes('team-35'); i++) pages += press('\x1b[6~');
	assert.equal(new Set(pages.match(/team-\d+/g)).size, rows.length);
	assert.ok(press('team-21', enter).includes('team-21'));
});

test('classifier entries appear as classifiers, never as missing from /model, and show dual forms', async (t) => {
	const { state } = await sample(
		t,
		[
			muse('copilot/decision-a', 'copilot', {
				name: 'Shared Title',
				limit: { context: 64000 },
				reasoning: false,
			}),
			muse('dual-model', 'plugin', {
				name: 'Shared Title',
				limit: { context: 50000, output: 4096 },
				reasoning: false,
			}),
			muse('plain-chat', 'plugin', { name: 'Plain Chat' }),
			muse('copilot/no-limit', 'copilot', { name: 'Broken Cls', limit: {} }),
		],
		[
			codex('copilot/decision-a', { supports_decisions: true }),
			codex('dual-model', { supports_decisions: true }),
			codex('copilot/no-limit', { supports_decisions: true }),
		],
		{
			autoUpdatePiDev: false,
			classifierModels: {
				'copilot/decision-a': {
					cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
				},
			},
		},
	);
	const messages: { text: string; type?: string }[] = [];
	const ctx = rpcContext(messages);
	await command(state, 'status', ctx);
	assert.equal(messages[0]?.type, 'info');
	assert.ok(messages[0]?.text.includes('2 chat + 2 classifiers available'), messages[0]?.text);
	assert.ok(!messages[0]?.text.includes('not listed in /model'), messages[0]?.text);
	assert.ok(messages[0]?.text.includes('1 classifier unavailable'), messages[0]?.text);

	const refreshed = await refreshNotices(state);
	assert.deepEqual(refreshed, ['Model sync complete (2 chat + 2 classifiers available)']);

	// Dual-form /cpa show prints both; single-classifier details show protocol, limits and price.
	await command(state, 'show dual-model', ctx);
	assert.ok(messages[1]?.text.includes('Chat: Shared Title'));
	assert.ok(messages[1]?.text.includes('Classifier: Shared Title'));
	await command(state, 'show copilot/decision-a', ctx);
	assert.ok(messages[2]?.text.includes('classifier'));
	assert.ok(messages[2]?.text.includes('OpenAI Decisions'));
	assert.ok(messages[2]?.text.includes('64,000'));
	assert.ok(messages[2]?.text.includes('$1 input · $2 output'));
	// Unavailable classifier explains the remedy in classifierModels, not models.
	await command(state, 'show copilot/no-limit', ctx);
	assert.ok(messages[3]?.text.includes('classifierModels'));

	// Chat rows come before classifier rows even when Muse lists the classifier first.
	assert.deepEqual(
		catalog(state.snapshot).map((entry) => `${entry.type}:${entry.id}`),
		[
			'chat:dual-model',
			'chat:plain-chat',
			'classifier:copilot/decision-a',
			'classifier:dual-model',
			'classifier:copilot/no-limit',
		],
	);

	// Completion deduplicates IDs shared by chat and classifier forms.
	const items = completions(state, 'show dual-');
	assert.equal(items?.length, 1);
	assert.equal(items?.[0]?.value, 'show dual-model');
	assert.match(items?.[0]?.description ?? '', /chat \+ classifier/);

	// Wide and narrow panels list classifier rows with type label and keep selection on refresh.
	for (const width of [32, 80]) {
		const { press } = openPanel(state, width);
		const list = press(enter);
		assert.ok(list.includes('UNAVAILABLE'), list);
		const filtered = press('copilot/decision-a');
		assert.ok(filtered.includes('Classifier'), filtered);
		const detail = press(enter).replace(/\s+/g, ' ');
		assert.ok(detail.includes('OpenAI Decisions'), detail);
		assert.ok(state.snapshot);
		state.snapshot = { ...state.snapshot, syncedAt: Date.now() + 1 };
		const after = press().replace(/\s+/g, ' ');
		assert.ok(after.includes('OpenAI Decisions'), after);
	}
});

test('availability keeps unavailable classifiers out of chat totals', async (t) => {
	const { state } = await sample(
		t,
		[muse('plain-chat'), muse('copilot/no-limit', 'copilot', { limit: {} })],
		[codex('copilot/no-limit', { supports_decisions: true })],
	);
	assert.ok(state.snapshot);
	assert.equal(modelAvailability(state.snapshot), '1 chat available');
	const refreshed = await refreshNotices(state);
	assert.ok(refreshed[0]?.includes('1 classifier unavailable'));
});

test('Codex catalog warnings appear in status summaries and narrow panel Status page', async (t) => {
	const { state, requests } = await sample(t, [muse('chat-one')]);
	const messages: { text: string; type?: string }[] = [];
	const ctx = rpcContext(messages);
	state.codexWarning = { status: 404 };
	await command(state, 'status', ctx);
	assert.equal(messages[0]?.type, 'warning');
	assert.match(messages[0]?.text ?? '', /HTTP 404/);
	assert.match(messages[0]?.text ?? '', /Classifier discovery is incomplete/);

	const { press } = openPanel(state, 34);
	assert.match(press(), /Status.*classifier/);
	const statusPage = press(down, enter);
	assert.match(statusPage, /HTTP 404/);
	assert.ok(requests.length === 2);
});

type CustomFactory = Parameters<ExtensionCommandContext['ui']['custom']>[0];

async function runLoader(factory: CustomFactory, cancelAfter?: Promise<Request>) {
	const done = Promise.withResolvers<unknown>();
	const loader = await factory(tui, theme, keys as Parameters<CustomFactory>[2], done.resolve);
	try {
		if (cancelAfter) {
			await cancelAfter;
			loader.handleInput?.(esc);
		}
		return await done.promise;
	} finally {
		loader.dispose?.();
	}
}

test('both manual refresh actions report one pi.dev warning after the loader closes', async (t) => {
	initTheme('dark', false);
	const { state, models } = runtime(sandbox(t).directory);
	intercept(t, ({ url }) => {
		if (url.endsWith('/muse-code/models')) return Response.json({ data: [muse('chat')] });
		if (url.includes('/v1/models')) return Response.json({ models: [] });
		return Response.json({ example: [{ type: 'chat', id: 'incomplete' }] });
	});
	const notices: { message: string; type?: string }[] = [];
	let loading = false;
	const actions: PanelAction[] = ['refresh'];
	const ctx = {
		mode: 'tui',
		modelRegistry: models,
		ui: {
			theme,
			notify(message: string, type?: string) {
				assert.equal(loading, false);
				notices.push({ message, type });
			},
			async custom(factory: CustomFactory, options?: { blocked?: unknown }) {
				if (options?.blocked) return actions.shift();
				loading = true;
				const result = await runLoader(factory);
				loading = false;
				return result;
			},
		},
	} as unknown as ExtensionCommandContext;
	await command(state, '', ctx);
	assert.equal(notices.length, 1);
	await command(state, 'refresh', ctx);
	assert.equal(notices.length, 2);
	assert.deepEqual(notices[0], notices[1]);
	assert.equal(notices[0]?.type, 'info');
	const [summary, ...warning] = notices[0].message.split('\n');
	assert.ok(summary);
	assert.doesNotMatch(summary, /sync complete/i);
	assert.match(warning[0] ?? '', /Warning: pi\.dev.*built-in/);
	assert.match(warning[1] ?? '', /Reason: .*pi\.dev/);
	await command(state, 'status', ctx);
	assert.equal(notices[2]?.type, 'info');
	assert.ok(notices[2]?.message.endsWith(warning.join('\n')));
});

test('a superseded manual refresh cannot report the previous catalog as newly synced', async (t) => {
	const { state } = await sample(t);
	const notices: string[] = [];
	const ctx = {
		mode: 'rpc',
		modelRegistry: { refresh: async () => ({ aborted: false, errors: new Map() }) },
		ui: { notify: (_text: string, type: string) => notices.push(type) },
	} as unknown as ExtensionCommandContext;
	await command(state, 'refresh', ctx);
	assert.deepEqual(notices, ['error']);
});

test('Esc cancels the pending choice and reopens on the saved protocol', (t) => {
	const defaultProtocol = 'anthropic-messages';
	const { state } = runtime(sandbox(t, { defaultProtocol }).directory);
	const { press, actions } = openPanel(state);
	press(up, up, enter, enter);
	press(down, esc);
	press(enter, enter);
	assert.deepEqual(actions, [{ protocol: defaultProtocol }]);
});

test('the refresh loader aborts in-flight I/O and leaves the cache alone', async (t) => {
	initTheme('dark', false);
	const dir = sandbox(t);
	const app = runtime(dir.directory);
	const started = Promise.withResolvers<Request>();
	intercept(t, (request) => {
		started.resolve(request);
		return new Promise<Response>((_resolve, reject) => {
			request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true });
		});
	});
	const ctx = {
		mode: 'tui',
		modelRegistry: app.models,
		ui: {
			notify: assert.fail,
			custom: (factory: CustomFactory) => runLoader(factory, started.promise),
		},
	} as unknown as ExtensionCommandContext;
	await command(app.state, 'refresh', ctx);
	assert.ok((await started.promise).signal.aborted);
	assert.equal(app.state.snapshot, undefined);
});
