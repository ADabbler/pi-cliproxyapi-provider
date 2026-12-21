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

export function endpoint(root: string, api: Protocol) {
	switch (api) {
		case 'google-generative-ai':
			return `${root}/v1beta`;
		case 'anthropic-messages':
			return root;
		default:
			return `${root}/v1`;
	}
}

const defaults = {
	providerId: 'cliproxyapi',
	providerName: 'CLIProxyAPI',
	autoUpdatePiDev: true,
	defaultProtocol: 'openai-completions',
} as const;

export function configure(raw: ConfigFile) {
	const providerId = raw.providerId ?? defaults.providerId;
	if (getBuiltinProviders().some((id) => id === providerId))
		throw new Error(`${providerId} is a built-in Pi provider. Choose another providerId.`);
	return {
		providerId,
		providerName: raw.providerName ?? defaults.providerName,
		baseUrl: raw.baseUrl === undefined ? undefined : rootUrl(raw.baseUrl),
		defaultProtocol:
			raw.defaultProtocol === undefined ? defaults.defaultProtocol : raw.defaultProtocol,
		autoUpdatePiDev: raw.autoUpdatePiDev ?? defaults.autoUpdatePiDev,
		models: raw.models ?? ({} as Record<string, Override>),
	};
}
export type Config = ReturnType<typeof configure>;
export interface Connection {
	root: string;
	key: string;
}

export function identity(config: Config, connection: Connection) {
	return hash(
		'sha256',
		JSON.stringify([
			config.providerId,
			connection.root,
			connection.key,
			config.defaultProtocol,
			config.models,
		]),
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
	const load = (): ConfigFile => readFile(path, configSchema) ?? { ...defaults, models: {} };
	return {
		load,
		update(changes: ConfigFile) {
			writeFile(path, { ...load(), ...changes });
		},
		snapshot: join(directory, 'models.json'),
		catalog: join(directory, 'pi-dev.json'),
	};
}
