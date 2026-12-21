import { PI_AI_VERSION } from '@earendil-works/pi-ai';
import { type Config, type Connection, identity, readFile } from './config.ts';
import { prepare } from './models.ts';
import { references } from './references.ts';
import {
	type Codex,
	chatCatalog,
	codexSchema,
	type Muse,
	museSchema,
	type PublicCache,
	parse,
	publicCacheSchema,
	type Snapshot,
} from './schema.ts';

const day = 24 * 60 * 60 * 1000;
const musePath = '/muse-code/models';
const publicAddress = `https://pi.dev/api/models?types=chat&pi-version=${PI_AI_VERSION}`;
// Each request gets its own deadline so a slow pi.dev cannot cut short the CPA requests.
const requestTimeout = 30_000;

export class RejectedCredential extends Error {}

async function json(response: Response, source: string) {
	try {
		return (await response.json()) as unknown;
	} catch (cause) {
		throw new Error(`${source} returned invalid JSON`, { cause });
	}
}

async function list(connection: Connection, path: string, signal: AbortSignal) {
	let response: Response;
	const deadline = AbortSignal.any([signal, AbortSignal.timeout(requestTimeout)]);
	try {
		response = await fetch(connection.root + path, {
			headers: { Authorization: `Bearer ${connection.key}` },
			redirect: 'error',
			signal: deadline,
		});
	} catch (cause) {
		signal.throwIfAborted();
		if (!(cause instanceof TypeError)) throw cause;
		throw new Error('Could not reach CPA. Check the server URL and network connection.', { cause });
	}
	if (!response.ok) {
		const message = `${path} returned HTTP ${response.status}`;
		if (response.status === 401 && path === musePath) throw new RejectedCredential(message);
		if (response.status === 403) throw new Error(`${message}. Check access to this endpoint.`);
		if (response.status === 404)
			throw new Error(`${message}. Check the CPA root URL and reverse proxy settings.`);
		throw new Error(message);
	}
	return json(response, path);
}

async function updatePublic(
	cache: PublicCache | undefined,
	signal: AbortSignal,
): Promise<{ catalog: PublicCache; skipped: number }> {
	const response = await fetch(publicAddress, {
		headers: cache?.etag ? { 'If-None-Match': cache.etag } : {},
		signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeout)]),
		redirect: 'error',
	});
	const checkedAt = Date.now();
	if (response.status === 304 && cache) return { catalog: { ...cache, checkedAt }, skipped: 0 };
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
	const { data, skipped } = chatCatalog(await json(response, 'pi.dev'));
	return {
		catalog: {
			version: PI_AI_VERSION,
			checkedAt,
			etag: response.headers.get('etag') ?? undefined,
			data,
		},
		skipped,
	};
}

/** A pi.dev notice for `/cpa`: entries dropped from the saved catalog, or why older references are in use. */
export type PiDevWarning =
	| { skipped: number }
	| { source: 'cached' | 'built-in'; updateError?: string; cacheError?: string };

export interface Discovery {
	snapshot: Snapshot;
	catalog?: PublicCache;
	warning?: PiDevWarning;
	pendingLists?: { muse: Muse[]; codex?: Codex[] };
}

export async function discover(
	config: Config,
	connection: Connection,
	cachePath: string,
	mode: 'cached' | 'auto' | 'manual',
	parent?: AbortSignal,
	lists?: Discovery['pendingLists'],
): Promise<Discovery> {
	const signal = parent ?? new AbortController().signal;
	const muse =
		lists?.muse ?? parse(museSchema, await list(connection, musePath, signal), 'Muse').data;
	let current: PublicCache | undefined;
	let cacheError: string | undefined;
	try {
		const cached = readFile(cachePath, publicCacheSchema);
		if (cached?.version === PI_AI_VERSION) current = cached;
	} catch (error) {
		cacheError = error instanceof Error ? error.message : String(error);
	}
	const updateDue = config.autoUpdatePiDev && (!current || Date.now() - current.checkedAt >= day);
	let catalog: PublicCache | undefined;
	let updateError: string | undefined;
	let skipped = 0;
	if (mode === 'manual' || (mode === 'auto' && updateDue)) {
		try {
			const updated = await updatePublic(current, signal);
			catalog = updated.catalog;
			skipped = updated.skipped;
		} catch (error) {
			signal.throwIfAborted();
			updateError = error instanceof Error ? error.message : String(error);
		}
	}
	let warning: PiDevWarning | undefined;
	if (catalog) {
		if (skipped) warning = { skipped };
	} else if (cacheError || updateError)
		warning = { source: current ? 'cached' : 'built-in', updateError, cacheError };
	const lookup = references((catalog ?? current)?.data);
	const plan = prepare(muse, config, lookup);
	const codex = plan.needsCodex
		? (lists?.codex ??
			parse(codexSchema, await list(connection, '/v1/models?client_version=pi', signal), 'Codex')
				.models)
		: undefined;
	signal.throwIfAborted();
	const result = plan.finish(connection.root, codex);
	const snapshot = { identity: identity(config, connection), syncedAt: Date.now(), ...result };
	// Let the first background price check reuse the lists fetched for CLI model selection.
	const pendingLists = mode === 'cached' && updateDue ? { muse, codex } : undefined;
	return { snapshot, catalog, warning, pendingLists };
}
