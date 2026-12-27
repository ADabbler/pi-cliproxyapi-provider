import { PI_AI_VERSION } from '@earendil-works/pi-ai';
import { type Config, type Connection, fingerprint, readFile } from './config.ts';
import { prepare } from './models.ts';
import { classifierReferences, references } from './references.ts';
import {
	type Codex,
	codexSchema,
	type Muse,
	modelCatalog,
	museSchema,
	type PublicCache,
	parse,
	publicCacheFormat,
	publicCacheSchema,
	type Snapshot,
} from './schema.ts';

const day = 24 * 60 * 60 * 1000;
const musePath = '/muse-code/models';
const codexPath = '/v1/models?client_version=pi';
const publicAddress = `https://pi.dev/api/models?types=chat&pi-version=${PI_AI_VERSION}`;
// Each request gets its own deadline so a slow pi.dev cannot cut short the CPA requests.
const requestTimeout = 30_000;

export class RejectedCredential extends Error {}
export class CpaHttpError extends Error {
	readonly path: string;
	readonly status: number;

	constructor(path: string, status: number, detail?: string) {
		super(`${path} returned HTTP ${status}${detail ? `. ${detail}` : ''}`);
		this.path = path;
		this.status = status;
	}
}

/** Codex catalog could not be read because the gateway does not serve it to this key. */
export interface CodexWarning {
	status: number;
}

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
		if (response.status === 401 && path === musePath)
			throw new RejectedCredential(`${path} returned HTTP ${response.status}`);
		let detail: string | undefined;
		if (response.status === 403) detail = 'Check access to this endpoint.';
		else if (response.status === 404) detail = 'Check the CPA root URL and reverse proxy settings.';
		throw new CpaHttpError(path, response.status, detail);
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
	const { data, skipped } = modelCatalog(await json(response, 'pi.dev'));
	return {
		catalog: {
			version: PI_AI_VERSION,
			format: publicCacheFormat,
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
	codexWarning?: CodexWarning;
	pendingLists?: {
		muse: Muse[];
		codex?: Codex[];
		codexWarning?: CodexWarning;
	};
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
	// Muse and Codex catalogs are independent and run concurrently in a fixed request order.
	const museRequest = lists
		? Promise.resolve(lists.muse)
		: list(connection, musePath, signal).then((value) => parse(museSchema, value, 'Muse').data);
	const codexRequest: Promise<{
		codex?: Codex[];
		codexWarning?: CodexWarning;
	}> = lists
		? Promise.resolve({ codex: lists.codex, codexWarning: lists.codexWarning })
		: list(connection, codexPath, signal).then(
				(value) => ({ codex: parse(codexSchema, value, 'Codex').models }),
				(error: unknown) => {
					if (error instanceof CpaHttpError && (error.status === 403 || error.status === 404))
						return { codexWarning: { status: error.status } };
					throw error;
				},
			);
	const [muse, codexResult] = await Promise.all([museRequest, codexRequest]);
	let current: PublicCache | undefined;
	let cacheError: string | undefined;
	try {
		const cached = readFile(cachePath, publicCacheSchema);
		if (cached?.version === PI_AI_VERSION && cached.format === publicCacheFormat) current = cached;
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
	const refData = (catalog ?? current)?.data;
	const lookup = {
		chat: references(refData),
		classifier: classifierReferences(refData),
	};
	signal.throwIfAborted();
	const snapshot = {
		fingerprint: fingerprint(config, connection),
		syncedAt: Date.now(),
		models: prepare(muse, config, lookup).finish(codexResult.codex),
	};
	// Let the first background price check reuse the lists fetched for CLI model selection.
	const pendingLists = mode === 'cached' && updateDue ? { muse, ...codexResult } : undefined;
	return { snapshot, catalog, warning, codexWarning: codexResult.codexWarning, pendingLists };
}
