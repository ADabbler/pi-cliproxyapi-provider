import { join } from 'node:path';
import {
	type ExtensionAPI,
	getAgentDir,
	readStoredCredential,
} from '@earendil-works/pi-coding-agent';
import { createCpa } from './provider.ts';
import { command, completions } from './ui.ts';

export default async function cpa(pi: ExtensionAPI) {
	const { provider, state, bootstrap } = createCpa(
		join(getAgentDir(), 'pi-cliproxyapi-provider'),
		process.env,
	);
	// Pi selects the initial CLI model after a cache-only refresh.
	if (
		process.env.CPA_API_KEY &&
		process.env.CPA_BASE_URL &&
		!state.offline &&
		!readStoredCredential(provider.id)
	) {
		await bootstrap();
	}
	pi.registerProvider(provider);
	pi.registerCommand('cpa', {
		description: `Manage ${state.config.providerName} models and settings`,
		getArgumentCompletions: (prefix) => completions(state, prefix),
		handler: (args, ctx) => command(state, args, ctx),
	});
}
