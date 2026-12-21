import {
	type Api,
	clampThinkingLevel,
	type Model,
	type SimpleStreamOptions,
	type TranscriptContext,
} from '@earendil-works/pi-ai';

export function checkInput(model: Model<Api>, context: TranscriptContext) {
	for (const message of context.messages) {
		if (message.role !== 'user' && message.role !== 'toolResult') continue;
		const blocks = message.content;
		if (typeof blocks === 'string') {
			if (!model.input.includes('text')) throw new Error(`${model.id} does not accept text`);
			continue;
		}
		for (const part of blocks) {
			if (!model.input.includes(part.type))
				throw new Error(`${model.id} does not accept ${part.type} input`);
		}
	}
}

interface GooglePayload {
	config?: { thinkingConfig?: { thinkingBudget?: number; thinkingLevel?: string } };
}

// Pi may emit an automatic budget for an unfamiliar ID despite an explicit level mapping.
export function simpleStreamOptions(model: Model<Api>, options?: SimpleStreamOptions) {
	if (model.api !== 'google-generative-ai' || !options?.reasoning) return options;
	const level = clampThinkingLevel(model, options.reasoning);
	const selected = model.thinkingLevelMap?.[level];
	if (!selected || level === 'off') return options;
	// Pi uses the high budget for xhigh. Preserve an explicitly requested -1.
	const mapped = selected.toLowerCase();
	const budget = mapped === 'xhigh' ? 'high' : mapped;
	if (options.thinkingBudgets?.[budget as keyof typeof options.thinkingBudgets] !== undefined)
		return options;
	return {
		...options,
		onPayload(payload, requestModel) {
			const config = (payload as GooglePayload).config?.thinkingConfig;
			if (config?.thinkingBudget === -1 && config.thinkingLevel === undefined) {
				delete config.thinkingBudget;
				config.thinkingLevel = selected.toUpperCase();
			}
			return options.onPayload?.(payload, requestModel);
		},
	} satisfies SimpleStreamOptions;
}
