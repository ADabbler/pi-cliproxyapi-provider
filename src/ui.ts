import { BorderedLoader, type ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import type { AutocompleteItem } from '@earendil-works/pi-tui';
import {
	matches,
	modelAvailability,
	modelDetails,
	noCatalog,
	piDevWarning,
	syncTime,
} from './model-view.ts';
import { type PanelAction, type PanelStart, panel } from './panel.ts';
import type { State } from './provider.ts';

const actions = [
	{ value: 'status', description: 'Check model availability and last sync' },
	{ value: 'show', description: 'Inspect a model or see why it was excluded' },
	{ value: 'refresh', description: 'Sync models and check reference prices' },
];

export function completions(state: State, prefix: string): AutocompleteItem[] | null {
	let items: AutocompleteItem[];
	if (prefix.startsWith('show ')) {
		const query = prefix.slice(5);
		const details = state.snapshot?.details ?? [];
		if (details.some((d) => d.id === query)) return null;
		items = details
			.filter((d) => matches(d, query))
			.map((d) => ({
				value: `show ${d.id}`,
				label: d.id,
				description: d.name === d.id ? undefined : d.name,
			}));
	} else {
		if (actions.some(({ value }) => value === prefix)) return null;
		items = actions
			.filter(({ value }) => value.startsWith(prefix))
			.map((action) => ({ ...action, label: action.value }));
	}
	return items.length ? items : null;
}

function color(ctx: ExtensionCommandContext, key: 'text' | 'muted', value: string) {
	return ctx.mode === 'tui' ? ctx.ui.theme.fg(key, value) : value;
}

function notifyStatus(state: State, ctx: ExtensionCommandContext, refreshed: boolean) {
	const { config, snapshot, offline, error, warning } = state;
	const theme = ctx.mode === 'tui' ? ctx.ui.theme : undefined;
	const provider = offline ? `${config.providerName} (offline)` : config.providerName;
	const lines: string[] = [];
	if (snapshot) {
		const count = modelAvailability(snapshot);
		const title =
			refreshed && !warning ? `Model sync complete (${count})` : `${provider} · ${count}`;
		lines.push(color(ctx, refreshed ? 'muted' : 'text', title));
		if (!refreshed) {
			const label = error ? 'Last successful sync' : 'Last synced';
			lines.push(color(ctx, 'muted', `${label} ${syncTime(snapshot.syncedAt, true)}`));
		}
		const notListed = snapshot.details.length - snapshot.models.length;
		if (notListed && (!refreshed || !snapshot.models.length)) {
			const hint = ctx.mode === 'tui' ? 'see /cpa → Models' : 'use /cpa show <model ID>';
			lines.push(color(ctx, 'muted', `${notListed} not listed in /model (${hint})`));
		}
	} else {
		lines.push(provider);
		if (!error) lines.push(noCatalog(state));
	}
	if (error) lines.push(theme ? theme.fg('error', `Error: ${error}`) : error);
	if (warning) lines.push(piDevWarning(warning, theme));
	// Keep mixed TUI output at info so Pi preserves each line's color.
	const message = lines.join('\n');
	if (ctx.mode === 'tui') return ctx.ui.notify(message, 'info');
	if (error) return ctx.ui.notify(message, 'error');
	ctx.ui.notify(message, warning ? 'warning' : 'info');
}

function describe(state: State, id: string, interactive: boolean) {
	const { snapshot } = state;
	if (!snapshot) throw new Error(state.error ?? noCatalog(state));
	if (!snapshot.details.length) throw new Error('CPA returned no models for this key.');
	const hint = interactive
		? 'Type a space after /cpa show to search by name or ID.'
		: 'Use a model ID from the last sync or run /cpa refresh.';
	if (!id) return `/cpa show <model ID>\n${hint}`;
	const detail = snapshot.details.find((d) => d.id === id);
	if (!detail) throw new Error(`No model with ID “${id}”.\n${hint}`);
	const model = snapshot.models.find((m) => m.id === id);
	const lines = [detail.name];
	modelDetails({ detail, model }, state.config.providerId, {
		pair: (key, value) => lines.push(key.padEnd(12) + value),
		section: (heading) => lines.push(model ? `\n${heading}` : `Not in /model (${heading})`),
		paragraph: (value) => lines.push(value),
	});
	return lines.join('\n');
}

async function refresh(
	state: State,
	ctx: ExtensionCommandContext,
	mode: 'all' | 'protocol' = 'all',
) {
	if (state.offline) throw new Error('Offline. Run /cpa refresh when Pi is online.');
	const id = state.config.providerId;
	const run = async (signal?: AbortSignal) => {
		const previous = state.snapshot;
		const result = await ctx.modelRegistry.refresh({
			providers: [id],
			force: true,
			allowNetwork: true,
			signal,
		});
		if (result.aborted) return false;
		const error = result.errors.get(id);
		if (error) {
			const lines = ['CPA refresh failed', `Reason: ${state.error ?? error.message}`];
			if (state.snapshot) {
				const time = syncTime(state.snapshot.syncedAt, true);
				lines.push(color(ctx, 'muted', `Using models synced ${time}`));
			}
			throw new Error(lines.join('\n'));
		}
		if (state.error) throw new Error(state.error);
		if (!state.snapshot && !state.root) throw new Error(`Run /login ${id} to connect CPA.`);
		// Pi can supersede this refresh without aborting the caller's signal.
		if (state.snapshot === previous) throw new Error('Refresh interrupted. Try again.');
		return true;
	};
	if (ctx.mode !== 'tui') return run();
	const result = await ctx.ui.custom<boolean | Error>((tui, theme, _keys, done) => {
		const loader = new BorderedLoader(
			tui,
			theme,
			mode === 'all' ? 'Refreshing models and prices…' : 'Updating model protocols…',
		);
		loader.onAbort = () => done(false);
		void run(loader.signal).then(
			(value) => {
				if (!loader.signal.aborted) done(value);
			},
			(error) => {
				if (!loader.signal.aborted) done(error instanceof Error ? error : new Error(String(error)));
			},
		);
		return loader;
	});
	if (result instanceof Error) throw result;
	return result;
}

export async function command(state: State, args: string, ctx: ExtensionCommandContext) {
	const input = args.trim();
	const manualRefresh = async () => {
		if (!(await refresh(state, ctx))) return false;
		if (input === 'refresh' || state.warning) notifyStatus(state, ctx, true);
		return true;
	};
	try {
		if (!input && ctx.mode === 'tui') {
			let start: PanelStart = 'home';
			for (;;) {
				const action = await ctx.ui.custom<PanelAction | undefined>(
					(tui, theme, keys, done) => panel(state, tui, theme, keys, done, start),
					{ blocked: { kind: 'question', message: `Manage ${state.config.providerName} models` } },
				);
				if (action === undefined) return;
				if (action === 'refresh') {
					start = (await manualRefresh()) ? 'updated' : 'refresh';
				} else if (action === 'auto') {
					state.setAutoUpdate(!state.config.autoUpdatePiDev);
					start = 'auto';
				} else {
					await state.setProtocol(action.protocol, () => refresh(state, ctx, 'protocol'));
					start = 'settings';
				}
			}
		}
		if (input === 'show' || input.startsWith('show '))
			return ctx.ui.notify(describe(state, input.slice(4).trim(), ctx.mode === 'tui'));
		if (input === 'refresh') {
			await manualRefresh();
			return;
		}
		if (input && input !== 'status')
			throw new Error('Use /cpa status, /cpa show <model ID> or /cpa refresh.');
		notifyStatus(state, ctx, false);
	} catch (error) {
		ctx.ui.notify(error instanceof Error ? error.message : String(error), 'error');
	}
}
