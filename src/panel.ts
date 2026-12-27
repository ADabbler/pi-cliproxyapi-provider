import { DynamicBorder, type Theme } from '@earendil-works/pi-coding-agent';
import {
	getSelectPageIndex,
	Input,
	type KeybindingsManager,
	type TUI,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from '@earendil-works/pi-tui';
import {
	catalog,
	codexWarning,
	matches,
	modelAvailability,
	modelCounts,
	modelDetails,
	modelTable,
	noCatalog,
	piDevWarning,
	protocolNames,
	syncTime,
} from './model-view.ts';
import type { State } from './provider.ts';
import { type Protocol, protocols } from './schema.ts';

const menu = ['Models', 'Status', 'Settings', 'Refresh'] as const;
const choices = [...protocols, null];
type Page = 'home' | Exclude<(typeof menu)[number], 'Refresh'> | 'protocol' | 'detail';
export type PanelAction = 'refresh' | 'auto' | { protocol: Protocol | null };
export type PanelStart = 'home' | 'refresh' | 'updated' | 'settings' | 'auto';

function shortcuts(keys: KeybindingsManager) {
	const names: Record<string, string> = {
		up: '↑',
		down: '↓',
		enter: 'Enter',
		escape: 'Esc',
		pageUp: 'PgUp',
		pageDown: 'PgDn',
	};
	const key = (action: 'up' | 'down' | 'confirm' | 'cancel' | 'pageUp' | 'pageDown') => {
		const name = keys.getKeys(`tui.select.${action}`)[0] ?? '';
		return names[name] ?? name;
	};
	return {
		move: key('up') + key('down'),
		confirm: key('confirm'),
		cancel: key('cancel'),
		scroll: [key('pageUp'), key('pageDown')].filter(Boolean).join('/'),
	};
}

export function panel(
	state: State,
	tui: Pick<TUI, 'requestRender' | 'terminal'>,
	theme: Theme,
	keys: KeybindingsManager,
	done: (action?: PanelAction) => void,
	start: PanelStart = 'home',
) {
	const accent = (s: string) => theme.fg('accent', theme.bold(s));
	const muted = (s: string) => theme.fg('muted', s);
	const text = (s: string) => theme.fg('text', s);
	const border = new DynamicBorder((s) => theme.fg('border', s));
	const search = new Input({
		prompt: theme.fg('border', '> '),
		placeholder: 'Search by name or ID',
		placeholderStyle: muted,
	});
	const hotkeys = shortcuts(keys);
	const { config } = state;
	let snapshot = state.snapshot;
	let all = catalog(snapshot);
	let entries = all;
	let query = '';
	let page: Page = start === 'settings' || start === 'auto' ? 'Settings' : 'home';
	let home = menu.indexOf('Models');
	if (page === 'Settings') home = menu.indexOf('Settings');
	else if (start !== 'home') home = menu.indexOf('Refresh');
	let setting = start === 'auto' ? 1 : 0;
	let updated = start === 'updated';
	let choice = 0;
	let selected = 0;
	let pageSize = 1;
	let scroll = 0;
	let maxScroll = 0;
	let followSelection = true;

	function filter() {
		query = search.getValue().trim().toLowerCase();
		entries = query ? all.filter((entry) => matches(entry, query)) : all;
		selected = 0;
	}

	function handleInput(data: string) {
		let move = 0;
		if (keys.matches(data, 'tui.select.up')) move = -1;
		else if (keys.matches(data, 'tui.select.down')) move = 1;
		const cycle = (index: number, length: number) => (index + move + length) % length;
		const enter = keys.matches(data, 'tui.select.confirm');
		const paging = page === 'Models';
		const jump = getSelectPageIndex(
			keys,
			data,
			paging ? selected : scroll,
			paging ? entries.length : maxScroll + 1,
			pageSize,
		);
		updated = false;
		if (keys.matches(data, 'tui.select.cancel')) {
			if (page === 'home') return done();
			if (page === 'Models' && search.getValue()) {
				const current = entries[selected];
				search.setValue('');
				filter();
				if (current) selected = all.indexOf(current);
			} else if (page === 'detail') page = 'Models';
			else if (page === 'protocol') page = 'Settings';
			else page = 'home';
		} else if (jump !== undefined) {
			if (page === 'Models') selected = jump;
			else scroll = jump;
		} else if (page === 'home') {
			if (move) home = cycle(home, menu.length);
			else if (enter) {
				const item = menu[home];
				if (item === 'Refresh') return done('refresh');
				if (item) page = item;
			} else {
				search.handleInput(data);
				if (search.getValue()) {
					home = menu.indexOf('Models');
					page = 'Models';
					filter();
				}
			}
		} else if (page === 'Settings') {
			if (move) setting = cycle(setting, 2);
			if (enter) {
				if (setting === 1) return done('auto');
				choice = choices.indexOf(config.defaultProtocol);
				page = 'protocol';
			}
		} else if (page === 'protocol') {
			if (move) choice = cycle(choice, choices.length);
			const protocol = choices[choice];
			if (enter && protocol !== undefined) return done({ protocol });
		} else if (page === 'Models' || page === 'detail') {
			if (move && entries.length) selected = cycle(selected, entries.length);
			else if (enter && entries.length) page = 'detail';
			else if (page === 'Models') {
				const before = search.getValue();
				search.handleInput(data);
				if (before !== search.getValue()) filter();
			}
		}
		followSelection = jump === undefined;
		tui.requestRender();
	}

	function render(width: number) {
		if (snapshot !== state.snapshot) {
			const current = entries[selected];
			const key = current && `${current.type}\0${current.id}`;
			snapshot = state.snapshot;
			all = catalog(snapshot);
			filter();
			const index = key ? entries.findIndex((e) => `${e.type}\0${e.id}` === key) : -1;
			if (index >= 0) selected = index;
			else if (page === 'detail') page = 'Models';
		}
		const w = Math.max(1, Math.min(width - 4, page === 'Models' || page === 'Status' ? 76 : 66));
		const height = Math.min(tui.terminal.rows - 2, 28);
		const narrow = w < 38;
		const header: string[] = [];
		const body: string[] = [];
		let activeRow = 0;
		const hints = [''];
		const hint = (key: string, action: string) => {
			if (!key) return;
			const label = text(key) + (action ? ` ${muted(action)}` : '');
			const last = hints.at(-1) ?? '';
			if (last && visibleWidth(last) + visibleWidth(label) + 2 > w) hints.push(label);
			else hints[hints.length - 1] = last ? `${last}  ${label}` : label;
		};
		const title = (name: string, extra = '') => {
			const gap = w - visibleWidth(name) - visibleWidth(extra);
			header.push(accent(name) + (extra && gap >= 2 ? ' '.repeat(gap) + muted(extra) : ''), '');
		};
		const paragraph = (s: string) => body.push(...wrapTextWithAnsi(muted(s), w));
		const section = (s: string) => body.push('', ...wrapTextWithAnsi(accent(s), w), '');
		const pair = (key: string, value: string) => {
			const size = w < 55 ? 13 : 16;
			if (w < 26) {
				body.push(muted(key), ...wrapTextWithAnsi(text(value), w));
				return;
			}
			const values = wrapTextWithAnsi(text(value), w - size);
			for (const [i, line] of values.entries())
				body.push(muted((i ? '' : key).padEnd(size)) + line);
		};
		const option = (active: boolean, name: string, value?: string) => {
			if (active) activeRow = body.length;
			const label = active ? accent(`→ ${name}`) : `  ${text(name)}`;
			if (!value) body.push(label);
			else if (w < 41) body.push(label, `    ${muted(value)}`);
			else body.push(truncateToWidth(label, 25, '…', true) + muted(value));
		};
		const { move, confirm, cancel } = hotkeys;
		const current = entries[selected];
		if (page === 'home') {
			header.push(accent(config.providerName));
			if (snapshot) {
				const count = modelAvailability(snapshot);
				const label = state.error ? 'Last successful sync' : 'Synced';
				const time = `${label} ${syncTime(snapshot.syncedAt)}`;
				const sync =
					updated && !state.warning && !state.codexWarning && !state.error
						? theme.fg('success', time)
						: muted(time);
				const summary = muted(`${count} · `) + sync;
				if (visibleWidth(summary) <= w) header.push(summary);
				else header.push(...wrapTextWithAnsi(muted(count), w), ...wrapTextWithAnsi(sync, w));
			} else if (!state.error) header.push(...wrapTextWithAnsi(muted(noCatalog(state)), w));
			if (state.offline) header.push(muted('Offline'));
			header.push('');
			menu.forEach((name, i) => {
				if (name === 'Refresh') body.push('');
				let note = '';
				if (name === 'Status') {
					if (state.error) note = theme.fg('error', '  ⚠ Sync failed');
					else if (state.warning) note = theme.fg('warning', '  ⚠ pi.dev');
					else if (state.codexWarning) note = theme.fg('warning', '  ⚠ classifier');
				}
				option(i === home, name + note);
			});
			hint(move, 'move');
			hint(confirm, menu[home] === 'Refresh' ? 'refresh' : 'open');
			if (w >= 46) hint('Type', 'to search');
			hint(cancel, 'close');
		} else if (page === 'Status') {
			title(page, state.offline ? 'offline' : '');
			const root = state.root ?? config.baseUrl;
			if (root) pair('server', root.replace(/^https?:\/\//, ''));
			if (snapshot) {
				const counts = modelCounts(snapshot);
				pair(state.error ? 'last success' : 'last sync', syncTime(snapshot.syncedAt, true));
				section('Models');
				if (!counts.classifiers && !counts.unavailableClassifiers) {
					pair('available', String(counts.chat));
					if (counts.unavailableChat) pair('not listed', String(counts.unavailableChat));
				} else {
					pair('chat', `${counts.chat} available`);
					pair('classifiers', `${counts.classifiers} available`);
					if (counts.unavailableChat) pair('not listed', String(counts.unavailableChat));
					if (counts.unavailableClassifiers)
						pair('unavailable', String(counts.unavailableClassifiers));
				}
			} else if (!state.error) paragraph(noCatalog(state));
			if (state.error)
				body.push('', ...wrapTextWithAnsi(theme.fg('error', `Error: ${state.error}`), w));
			if (state.warning) body.push('', ...wrapTextWithAnsi(piDevWarning(state.warning, theme), w));
			if (state.codexWarning)
				body.push('', ...wrapTextWithAnsi(codexWarning(state.codexWarning, theme), w));
			hint(cancel, 'back');
		} else if (page === 'Settings') {
			title(page);
			const api = config.defaultProtocol;
			option(setting === 0, 'Default protocol', api ? protocolNames[api] : 'Hide unmatched');
			option(setting === 1, 'Auto-sync from pi.dev', config.autoUpdatePiDev ? 'on' : 'off');
			body.push('');
			if (setting === 0)
				paragraph(
					api
						? 'Used only when the protocol is unknown.'
						: 'Hide models with an unknown protocol from /model.',
				);
			else
				paragraph(
					config.autoUpdatePiDev
						? 'Check for model data and prices every 24 hours during sync.'
						: 'Check pi.dev only when you refresh manually.',
				);
			hint(move, 'move');
			hint(confirm, setting === 1 ? 'toggle' : 'change');
			hint(cancel, 'back');
		} else if (page === 'protocol') {
			title('Default protocol');
			choices.forEach((api, i) => {
				if (api === null) body.push('');
				option(i === choice, api ? protocolNames[api] : 'Hide unmatched models');
			});
			hint(move, 'move');
			hint(confirm, 'select');
			hint(cancel, 'cancel');
		} else if (page === 'Models') {
			if (entries.length > 1) hint(move, w < 32 ? '' : 'move');
			if (entries.length) hint(confirm, 'details');
			hint(cancel, search.getValue() ? 'clear' : 'back');
			const space = height - 7 - hints.length - Number(narrow) - (height >= 21 ? 2 : 0);
			const table = modelTable(entries, selected, query, theme, w, space);
			pageSize = table.pageSize;
			const count = entries.length;
			const position = count > pageSize ? `${selected + 1} / ${count}` : '';
			title(
				page,
				query && count && !position ? `${count} ${count === 1 ? 'match' : 'matches'}` : position,
			);
			header.push(...search.render(w), '');
			if (table.summary) hints.unshift(muted(table.summary));
			if (count) body.push(...table.rows);
			else if (query) paragraph('  No matching models');
			else if (snapshot) paragraph('  No models returned by CPA');
			else paragraph(noCatalog(state));
		} else if (current) {
			title(current.name, entries.length > 1 ? `${selected + 1} / ${entries.length}` : '');
			modelDetails(current, { pair, section, paragraph }, w);
			if (entries.length > 1) hint(move, 'browse');
			hint(cancel, 'back');
		}
		const room = () => height - header.length - hints.length - 3;
		if (body.length > room() && header[1] === '') header.splice(1, 1);
		if (body.length > room() && header.at(-1) === '') header.pop();
		if (body.length > room()) hints.unshift(muted(`${hotkeys.scroll} scroll`));
		const visible = Math.max(1, room());
		maxScroll = Math.max(0, body.length - visible);
		if (page !== 'Models') pageSize = visible;
		scroll = followSelection ? Math.max(0, activeRow + 1 - visible) : Math.min(scroll, maxScroll);
		const padding = body.length + 2 <= visible ? [''] : [];
		const rows = [...header, ...body.slice(scroll, scroll + visible), '', ...hints];
		const rule = border.render(width);
		return [
			...rule,
			...padding,
			...rows.map((row) => truncateToWidth(`  ${row}`, width - 2, '…')),
			...padding,
			...rule,
		];
	}

	return {
		capturesViewportInput: true,
		get focused() {
			return search.focused;
		},
		set focused(value: boolean) {
			search.focused = value;
		},
		invalidate() {
			search.invalidate();
		},
		handleInput,
		render,
	};
}
