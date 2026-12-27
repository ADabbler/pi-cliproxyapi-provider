import { getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import type { Theme } from '@earendil-works/pi-coding-agent';
import { truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';
import type { CodexWarning, PiDevWarning } from './discovery.ts';
import type { ActiveCatalog } from './models.ts';
import type { State } from './provider.ts';
import type { Protocol } from './schema.ts';

type Detail = ActiveCatalog['catalog'][number];
type Entry = Detail & { shared: boolean };

export const protocolNames: Record<Protocol, string> = {
	'openai-completions': 'Chat Completions',
	'openai-responses': 'Responses',
	'anthropic-messages': 'Messages',
	'google-generative-ai': 'Generative AI',
};

export function matches(detail: Detail, query: string) {
	const term = query.toLowerCase();
	return detail.name.toLowerCase().includes(term) || detail.id.toLowerCase().includes(term);
}

function incomplete(detail: Detail) {
	return /^(missing |unknown reference )/.test(detail.reason ?? '');
}

export function modelCounts(snapshot: ActiveCatalog) {
	let unavailableChat = 0;
	let unavailableClassifiers = 0;
	for (const entry of snapshot.catalog) {
		if (entry.model) continue;
		if (entry.type === 'classifier') unavailableClassifiers++;
		else unavailableChat++;
	}
	return {
		total: snapshot.catalog.length,
		chat: snapshot.models.length,
		classifiers: snapshot.classifiers.length,
		unavailableChat,
		unavailableClassifiers,
	};
}

export function modelAvailability(snapshot: ActiveCatalog) {
	const counts = modelCounts(snapshot);
	if (!counts.total) return 'No models returned for this key';
	if (!counts.classifiers && !counts.unavailableClassifiers)
		return counts.chat === counts.total
			? `${counts.chat} ${counts.total === 1 ? 'model' : 'models'} available`
			: `${counts.chat} of ${counts.total} models available`;
	return `${counts.chat} chat + ${counts.classifiers} ${counts.classifiers === 1 ? 'classifier' : 'classifiers'} available`;
}

export function syncTime(at: number, full = false) {
	const date = new Date(at);
	const time = date.toTimeString().slice(0, 5);
	if (date.toDateString() === new Date().toDateString())
		return full ? `today at ${time}` : `at ${time}`;
	return `${date.toLocaleDateString()} at ${time}`;
}

export function noCatalog(state: State) {
	if (state.offline) return 'No saved models. Run /cpa refresh when online.';
	if (state.root) return 'No models synced yet. Run /cpa refresh.';
	return `Run /login ${state.config.providerId} to connect.`;
}

export function piDevWarning(warning: PiDevWarning, theme?: Theme) {
	let message: string;
	if ('skipped' in warning) {
		message = `Skipped ${warning.skipped} invalid pi.dev ${warning.skipped === 1 ? 'entry' : 'entries'}.`;
	} else {
		const { source, updateError, cacheError } = warning;
		const short = updateError && visibleWidth(updateError) <= 40 && !updateError.includes('\n');
		const issue = updateError ? 'pi.dev update failed' : 'Invalid pi.dev cache';
		const title = short ? `${issue} (${updateError}).` : `${issue}.`;
		const lines = [`${title} Using ${source} data and prices.`];
		if (updateError && !short) lines.push(`Reason: ${updateError}`);
		if (cacheError) lines.push(`Cache error: ${cacheError}`);
		message = lines.join('\n');
	}
	return theme ? theme.fg('warning', `Warning: ${message}`) : message;
}

export function codexWarning(warning: CodexWarning, theme?: Theme) {
	const remedy =
		warning.status === 403
			? 'Check access to this endpoint on CPA or its reverse proxy.'
			: 'Check the CPA root URL and reverse proxy settings.';
	const message = [
		`Classifier discovery is incomplete: /v1/models?client_version=pi returned HTTP ${warning.status}.`,
		`Classifier models marked by CPA are not added until it succeeds. ${remedy}`,
	].join('\n');
	return theme ? theme.fg('warning', `Warning: ${message}`) : message;
}

export function catalog(snapshot?: ActiveCatalog) {
	if (!snapshot) return [];
	const names = Map.groupBy(snapshot.catalog, (detail) => detail.name);
	const availableChats: Entry[] = [];
	const availableClassifiers: Entry[] = [];
	const otherChats: Entry[] = [];
	const otherClassifiers: Entry[] = [];
	for (const detail of snapshot.catalog) {
		const shared = names.get(detail.name)?.length !== 1 && detail.name !== detail.id;
		const entry = { ...detail, shared };
		if (detail.model) {
			(detail.type === 'classifier' ? availableClassifiers : availableChats).push(entry);
		} else {
			(detail.type === 'classifier' ? otherClassifiers : otherChats).push(entry);
		}
	}
	return [...availableChats, ...availableClassifiers, ...otherChats, ...otherClassifiers];
}

function modelIssue(reason: string, type: 'chat' | 'classifier'): [string, string?] {
	const map = type === 'classifier' ? 'classifierModels' : 'models';
	if (reason === 'missing api')
		return [
			'Unknown protocol',
			'Choose a default protocol in /cpa → Settings or set api for this model in models in config.json.',
		];
	if (reason.startsWith('missing ')) {
		const fields = reason.slice('missing '.length).split(', ');
		const limits = fields.every((key) => key === 'contextWindow' || key === 'maxTokens');
		return [
			limits ? 'Missing limits' : 'Missing fields',
			`Set ${fields.join(', ')} for this model in ${map} in config.json.`,
		];
	}
	if (reason.startsWith('unknown reference '))
		return [
			'Unknown reference',
			`Check the reference field in ${map} in config.json. Pi could not find ${reason.slice('unknown reference '.length)}.`,
		];
	const nameHint =
		'The name or ID suggests this task. For a chat model, set enabled to true in models in config.json.';
	switch (reason) {
		case 'disabled':
			return ['Disabled', `This model is disabled in ${map} in config.json.`];
		case 'no text output':
			return ['No text output', 'Chat models must be able to return text.'];
		case 'image generation':
			return [
				'Image generation',
				'If this model also returns text, set enabled to true in models in config.json to use it for chat.',
			];
		case 'moderation':
			return ['Moderation', nameHint];
		case 'auto review':
			return ['Auto review', nameHint];
		case 'embedding':
			return ['Embedding', nameHint];
		case 'reranking':
			return ['Reranking', nameHint];
		default:
			return [reason];
	}
}

function highlight(value: string, query: string, theme: Theme) {
	if (!query) return value;
	const start = value.toLowerCase().indexOf(query);
	if (start < 0) return value;
	return (
		value.slice(0, start) +
		theme.underline(value.slice(start, start + query.length)) +
		value.slice(start + query.length)
	);
}

function contextSize(tokens: number) {
	if (tokens < 1000) return String(tokens);
	if (tokens < 999_500) return `${Math.round(tokens / 1000)}K`;
	const million = tokens % 1_048_576 === 0 ? 1_048_576 : 1_000_000;
	return `${Math.round((tokens / million) * 10) / 10}M`;
}

function routeLabel(entry: Entry) {
	const { model } = entry;
	if (!model) return modelIssue(entry.reason ?? '', entry.type)[0];
	return model.api === 'openai-decisions' ? 'Classifier' : protocolNames[model.api];
}

export function modelTable(
	entries: Entry[],
	selected: number,
	query: string,
	theme: Theme,
	width: number,
	height: number,
) {
	const rows: string[] = [];
	const tiny = width < 38;
	const context = width >= 55;
	let protocolWidth = 0;
	if (!tiny) protocolWidth = context ? 20 : 16;
	const nameWidth = width - protocolWidth - (context ? 10 : 0);
	const columns = (name: string, protocol: string, size: string) =>
		truncateToWidth(name, nameWidth - 1, '…', true) +
		' ' +
		(tiny ? '' : truncateToWidth(protocol, protocolWidth, '…', true)) +
		(context ? size.padStart(10) : '');
	const rule = !tiny && height >= 11;
	let heading = 0;
	if (height >= 2) heading = rule ? 2 : 1;
	const center = (count: number) =>
		Math.max(0, Math.min(selected - Math.floor(count / 2), entries.length - count));
	const capacity = Math.max(1, height - heading);
	// Keep page jumps stable when the second section heading takes up rows.
	const both = !!entries[0]?.model && !entries.at(-1)?.model;
	const unavailableTitle = entries.some((entry) => !entry.model && entry.type === 'classifier')
		? '  UNAVAILABLE'
		: '  NOT LISTED';
	const pageSize = both ? Math.max(1, capacity - heading - 1) : capacity;
	let start = center(capacity);
	let last = Math.min(start + capacity, entries.length) - 1;
	if (entries[start]?.model && !entries[last]?.model) {
		start = center(pageSize);
		last = start + pageSize - 1;
	}
	let summary = '';
	let previous: boolean | undefined;
	for (const entry of entries.slice(start, last + 1)) {
		const { model, name, id } = entry;
		const listed = !!model;
		if (heading && previous !== listed) {
			if (rows.length) rows.push('');
			const title = listed
				? columns('  AVAILABLE', 'PROTOCOL', 'CONTEXT')
				: columns(unavailableTitle, 'REASON', '');
			rows.push(theme.fg('border', theme.bold(title)));
			if (rule) rows.push(theme.fg('borderMuted', '─'.repeat(width)));
			previous = listed;
		}
		const active = entries[selected] === entry;
		const showBoth = entry.shared && visibleWidth(`${name} [${id}]`) <= nameWidth - 3;
		const showId = entry.shared ? !showBoth : !name.toLowerCase().includes(query);
		const label = highlight(showId ? id : name, query, theme);
		const primary = active
			? theme.fg('accent', theme.bold(`→ ${label}`))
			: `  ${theme.fg('text', label)}`;
		const suffix = showBoth ? theme.fg('muted', ` [${highlight(id, query, theme)}]`) : '';
		const route = routeLabel(entry);
		const size = model ? contextSize(model.contextWindow) : '';
		const line = columns(
			primary + suffix,
			theme.fg(incomplete(entry) ? 'warning' : 'muted', route),
			size,
		);
		rows.push(active && !tiny ? theme.bg('selectedBg', line) : line);
		if (active && tiny) summary = [route, size].filter(Boolean).join(' · ');
	}
	return { rows, pageSize, summary };
}

interface DetailView {
	pair(key: string, value: string): void;
	section(title: string): void;
	paragraph(value: string): void;
}

export function modelDetails(detail: Detail, view: DetailView, width = Infinity) {
	const { model } = detail;
	const narrow = width < 38;
	if (detail.id !== detail.name || visibleWidth(detail.name) > width)
		view.pair('model ID', detail.id);
	if (detail.type === 'classifier') view.pair('type', 'classifier');
	if (!model) {
		const [title, help] = modelIssue(detail.reason ?? '', detail.type);
		if (title) view.section(title);
		if (help) view.paragraph(help);
		return;
	}
	if (model.api === 'openai-decisions') {
		view.pair('protocol', 'OpenAI Decisions');
		view.pair('context', `${model.contextWindow.toLocaleString('en-US')} tokens`);
		view.pair('input', model.input.join(', '));
		if (!detail.priced) view.pair('price', 'Unknown. Pi counts this usage as $0.');
		else {
			const { input, output, cacheRead, cacheWrite } = model.cost;
			view.section(narrow ? 'Price (USD per 1M)' : 'Reference price (USD per 1M tokens)');
			view.pair('input', `$${input}`);
			view.pair('output', `$${output}`);
			if (cacheRead || cacheWrite) view.pair('cache', `$${cacheRead} read · $${cacheWrite} write`);
		}
		return;
	}
	view.pair('protocol', protocolNames[model.api]);
	view.pair('context', `${model.contextWindow.toLocaleString('en-US')} tokens`);
	view.pair('max output', `${model.maxTokens.toLocaleString('en-US')} tokens`);
	view.pair('input', model.input.join(', '));
	view.pair(
		'thinking',
		model.reasoning ? getSupportedThinkingLevels(model).join(', ') : 'not supported',
	);
	if (!detail.priced) {
		view.pair('price', 'Unknown. Pi counts this usage as $0.');
		return;
	}
	const { input, output, cacheRead, cacheWrite } = model.cost;
	view.section(narrow ? 'Prices (USD per 1M tokens)' : 'Reference prices (USD per 1M tokens)');
	if (narrow) {
		view.pair('input', `$${input}`);
		view.pair('output', `$${output}`);
		if (cacheRead || cacheWrite) {
			view.pair('cache read', `$${cacheRead}`);
			view.pair('cache write', `$${cacheWrite}`);
		}
	} else {
		view.pair('tokens', `$${input} input · $${output} output`);
		if (cacheRead || cacheWrite) view.pair('cache', `$${cacheRead} read · $${cacheWrite} write`);
	}
}
