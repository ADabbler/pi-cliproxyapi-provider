import { hash, randomUUID } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { getBuiltinProviders } from '@earendil-works/pi-ai/providers/all';
import type { TSchema } from 'typebox';
import { type ConfigFile, configSchema, type Override, type Protocol, parse } from './schema.ts';

export function rootUrl(value: string) {
	const url = parseUrl(value);
	if (!url || !['http:', 'https:'].includes(url.protocol))
		throw new Error('Enter the CPA root URL starting with http:// or https://.');
	if (/[?#]/.test(url.href) || url.username || url.password)
		throw new Error('Enter the CPA root URL without credentials, query or fragment.');
	const path = url.pathname.replace(/\/+$/, '').replace(/\/+v1(?:beta)?$/i, '');
	return url.origin + path;
}

function parseUrl(value: string) {
	try {
		return new URL(value);
	} catch {
		return undefined;
	}
}

export function endpoint(root: string, api: Protocol | 'openai-decisions') {
	switch (api) {
		case 'google-generative-ai':
			return `${root}/v1beta`;
		case 'anthropic-messages':
			return root;
		default:
			return `${root}/v1`;
	}
}

export function configure(raw: ConfigFile) {
	const providerId = raw.providerId ?? 'cliproxyapi';
	if (getBuiltinProviders().some((id) => id === providerId))
		throw new Error(`${providerId} is a built-in Pi provider. Choose another providerId.`);
	return {
		providerId,
		providerName: raw.providerName ?? 'CLIProxyAPI',
		baseUrl: raw.baseUrl === undefined ? undefined : rootUrl(raw.baseUrl),
		defaultProtocol: raw.defaultProtocol === undefined ? 'openai-completions' : raw.defaultProtocol,
		autoUpdatePiDev: raw.autoUpdatePiDev ?? true,
		models: raw.models ?? ({} as Record<string, Override>),
		classifierModels: raw.classifierModels ?? {},
	};
}
export type Config = ReturnType<typeof configure>;
export interface Connection {
	root: string;
	key: string;
}

function orderedKeys(_key: string, value: unknown) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
	const obj = value as Record<string, unknown>;
	return Object.fromEntries(
		Object.keys(obj)
			.sort()
			.map((key) => [key, obj[key]]),
	);
}

export function fingerprint(config: Config, connection: Connection) {
	return hash(
		'sha256',
		JSON.stringify(
			[
				config.providerId,
				connection.root,
				connection.key,
				config.defaultProtocol,
				config.models,
				config.classifierModels,
			],
			orderedKeys,
		),
	);
}

export function readFile<S extends TSchema>(path: string, schema: S) {
	if (!existsSync(path)) return;
	let data: unknown;
	try {
		data = JSON.parse(readFileSync(path, 'utf8'));
	} catch (error) {
		throw new Error(`Cannot read ${path} as JSON`, { cause: error });
	}
	return parse(schema, data, path);
}

// Called synchronously inside Pi's generation-checked publication.
export function writeFile(path: string, value: unknown) {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	const temporary = `${path}.${randomUUID()}.tmp`;
	try {
		writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
		renameSync(temporary, path);
	} finally {
		if (existsSync(temporary)) unlinkSync(temporary);
	}
}

export function files(directory: string) {
	const path = join(directory, 'config.json');
	const read = () => readFile(path, configSchema);
	return {
		load: (): ConfigFile => read() ?? {},
		update(changes: ConfigFile) {
			const settings = read() ?? configure({});
			writeFile(path, { ...settings, ...changes });
		},
		snapshot: join(directory, 'models.json'),
		catalog: join(directory, 'pi-dev.json'),
	};
}
