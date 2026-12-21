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
import { type PanelAction, panel } from '../src/panel.ts';
import type { State } from '../src/provider.ts';
import { command, completions } from '../src/ui.ts';
import { intercept, muse, root, runtime, sandbox, server } from './fixtures.ts';

const color = (_name: string, value: string) => value;
const plain = (value: string) => value;
const theme = { fg: color, bg: color, bold: plain, underline: plain } as Theme;
const tui = { terminal: { rows: 26 }, requestRender() {} } as TUI;
const keys = getKeybindings();
const down = '\x1b[B',
	up = '\x1b[A',
	esc = '\x1b',
	enter = '\r';

async function sample(
	t: TestContext,
	rows = [
		muse('gemini-helium', 'gemini', { name: 'Helium model' }),
		muse('gpt-image-1', 'openai', { name: 'Image generator' }),
		muse('unknown', 'plugin', { limit: {} }),
	],
) {
	const dir = sandbox(t);
	const requests = server(t, rows);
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
	const ctx = {
		mode: 'rpc',
		ui: {
			notify(text: string, type?: string) {
				messages.push({ text, type });
			},
		},
	} as ExtensionCommandContext;
	await command(state, 'status', ctx);
	await command(state, 'show gemini-helium', ctx);
	await command(state, 'show unknown', ctx);
	await command(state, 'show missing', ctx);
	assert.equal(messages[0]?.type, 'info');
	assert.ok(messages[1]?.text.includes('gemini-helium'));
	assert.ok(messages[2]?.text.includes('contextWindow'));
	assert.ok(messages[2]?.text.includes('maxTokens'));
	assert.equal(messages[3]?.type, 'error');
	assert.equal(requests.length, 1);
});

test('clearing search keeps the selected model on a narrow screen', async (t) => {
	const { state, requests } = await sample(t);
	const { press, actions } = openPanel(state, 32);
	assert.ok(press(down, enter).includes(new URL(root).hostname));
	assert.ok(press(esc, 'Helium', enter).includes('gemini-helium'));
	assert.ok(press(esc, esc, up, enter).includes('maxTokens'));
	assert.ok(press(esc, 'image-1', esc, enter).includes('gpt-image-1'));
	press(esc, esc, up, enter);
	assert.deepEqual(actions, ['refresh']);
	assert.equal(requests.length, 1);
});

test('paging and searching distinguish models with the same display name', async (t) => {
	const rows = Array.from({ length: 36 }, (_, i) =>
		muse(`team-${i}`, 'community', { name: 'Shared', supports_decisions: i >= 19 }),
	);
	const { state } = await sample(t, rows);
	const { press } = openPanel(state);
	const first = press(enter);
	assert.ok(first.includes('team-0'));
	const next = press('\x1b[6~');
	assert.ok(!next.includes('team-0'));
	assert.ok(press('\x1b[5~').includes('team-0'));
	let pages = first;
	for (let i = 0; i < rows.length && !pages.includes('team-35'); i++) pages += press('\x1b[6~');
	assert.equal(new Set(pages.match(/team-\d+/g)).size, rows.length);
	assert.ok(press('team-21', enter).includes('team-21'));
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
			async custom(factory: Parameters<ExtensionCommandContext['ui']['custom']>[0]) {
				const done = Promise.withResolvers<unknown>();
				const loader = await factory(
					tui,
					theme,
					keys as Parameters<typeof factory>[2],
					done.resolve,
				);
				t.after(() => loader.dispose?.());
				await started.promise;
				loader.handleInput?.(esc);
				return done.promise;
			},
		},
	} as unknown as ExtensionCommandContext;
	await command(app.state, 'refresh', ctx);
	assert.ok((await started.promise).signal.aborted);
	assert.equal(app.state.snapshot, undefined);
});
