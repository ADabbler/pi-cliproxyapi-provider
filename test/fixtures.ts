import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { createModels, InMemoryCredentialStore } from '@earendil-works/pi-ai';
import { files, writeFile } from '../src/config.ts';
import { createCpa } from '../src/provider.ts';
import type { Codex, ConfigFile, Muse } from '../src/schema.ts';

export const root = 'https://mock.invalid/gateway';
export const key = randomUUID();
export const env = { CPA_BASE_URL: root, CPA_API_KEY: key };

type Meta = Muse['metadata']['muse-code'];
export function muse(id: string, owner = 'community', changes: Partial<Meta> = {}): Muse {
	return {
		id,
		owned_by: owner,
		metadata: {
			'muse-code': {
				name: id,
				reasoning: true,
				limit: { context: 131072, output: 8192 },
				modalities: { input: ['text', 'image'], output: ['text'] },
				variants: { low: {}, high: {} },
				...changes,
			},
		},
	};
}

export function sandbox(t: TestContext, config: ConfigFile | null = { autoUpdatePiDev: false }) {
	const directory = mkdtempSync(join(tmpdir(), 'pi-cpa-'));
	const paths = files(directory);
	const settings = join(directory, 'config.json');
	const authPath = join(directory, 'auth.json');
	if (config) writeFile(settings, config);
	t.after(() => {
		for (const file of [
			settings,
			authPath,
			paths.snapshot,
			paths.catalog,
			join(directory, 'models-store.json'),
			join(directory, 'pi-models.json'),
		]) {
			if (existsSync(file)) unlinkSync(file);
		}
		rmdirSync(directory);
	});
	return { directory, settings, authPath, ...paths };
}

export function runtime(
	directory: string,
	environment: NodeJS.ProcessEnv = env,
	credentials = new InMemoryCredentialStore(),
) {
	const instance = createCpa(directory, environment);
	const models = createModels({ credentials });
	models.setProvider(instance.provider);
	return { ...instance, models, credentials };
}

export function intercept(
	t: TestContext,
	respond: (request: Request) => Response | Promise<Response>,
) {
	const requests: Request[] = [];
	t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
		const request = new Request(input, init);
		requests.push(request);
		return respond(request);
	});
	return requests;
}

export function server(t: TestContext, data: Muse[], codex: Codex[] = []) {
	return intercept(t, (request) => {
		if (request.url === `${root}/muse-code/models`) return Response.json({ data });
		if (request.url === `${root}/v1/models?client_version=pi`)
			return Response.json({ models: codex });
		throw new Error(`Unexpected request to ${request.url}`);
	});
}

export const cost = { input: 3, output: 12, cacheRead: 0.3, cacheWrite: 3.75 };

export function reference(id: string, api: string, name = id) {
	return {
		id,
		api,
		name,
		input: ['text' as const],
		reasoning: false,
		cost,
		contextWindow: 200000,
		maxTokens: 32000,
	};
}

export function codex(id: string, changes: Partial<Codex> = {}): Codex {
	return { slug: id, ...changes };
}

export function classifierRef(id: string, contextWindow = 64000, name = id) {
	return {
		type: 'classifier' as const,
		id,
		name,
		api: 'openai-decisions',
		input: ['text' as const],
		contextWindow,
		cost: { input: 0.2, output: 0, cacheRead: 0.02, cacheWrite: 0 },
	};
}
