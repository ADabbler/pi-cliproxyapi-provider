import { BorderedLoader, type ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import type { AutocompleteItem } from '@earendil-works/pi-tui';
import { matches, modelAvailability, modelDetails, noCatalog, syncTime } from './model-view.ts';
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

function status(state: State, action: string, mode: ExtensionCommandContext['mode']) {
	const { config, snapshot, offline, error, warning } = state;
	const provider = offline ? `${config.providerName} · Offline` : config.providerName;
	if (!snapshot) return `${provider}\n${error ?? noCatalog(state)}`;

	const refreshed = action === 'refresh';
	const lines = [
		`${refreshed ? 'Model sync complete' : provider} · ${modelAvailability(snapshot)}`,
	];
	if (!refreshed) {
		const last = error ? 'Last successful sync' : 'Last sync';
		lines.push(`${last} · ${syncTime(snapshot.syncedAt, true)}`);
	}
	const notListed = snapshot.details.length - snapshot.models.length;
	if (notListed && (!refreshed || !snapshot.models.length)) {
		const hint = mode === 'tui' ? 'See /cpa → Models for reasons' : 'Use /cpa show <model ID>';
		lines.push(`${notListed} not listed in /model · ${hint}`);
	}
	if (error) lines.push(`Sync failed · ${error}`);
	else if (warning) lines.push(warning);
	return lines.join('\n');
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
		section: (heading) => lines.push(model ? `\n${heading}` : `Not in /model · ${heading}`),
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
			const saved = state.snapshot
				? `\nUsing models from the last sync · ${syncTime(state.snapshot.syncedAt, true)}`
				: '';
			throw new Error(`Refresh failed · ${state.error ?? error.message}${saved}`);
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
					start = (await refresh(state, ctx)) ? 'updated' : 'refresh';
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
			if (!(await refresh(state, ctx))) return;
		} else if (input && input !== 'status')
			throw new Error('Use /cpa status, /cpa show <model ID> or /cpa refresh.');
		const message = status(state, input, ctx.mode);
		if (state.error) return ctx.ui.notify(message, 'error');
		ctx.ui.notify(message, state.warning ? 'warning' : 'info');
	} catch (error) {
		ctx.ui.notify(error instanceof Error ? error.message : String(error), 'error');
	}
}
