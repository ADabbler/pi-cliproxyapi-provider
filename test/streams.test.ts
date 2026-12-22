import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { Context, Tool } from '@earendil-works/pi-ai';
import { key, muse, root, runtime, sandbox, server } from './fixtures.ts';

const context: Context = {
	systemPrompt: 'Help with local projects.',
	messages: [
		{
			role: 'user',
			content: [
				{ type: 'text', text: 'hello' },
				{ type: 'image', data: 'YWJj', mimeType: 'image/png' },
			],
			timestamp: 1,
		},
	],
	tools: [
		{
			name: 'echo',
			description: 'Return text',
			parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
			constrainedSampling: { type: 'json_schema', strict: 'prefer' },
		},
	],
};
const routes = [
	{ id: 'gpt-5', channel: 'openai', path: '/v1/responses', header: 'authorization' },
	{ id: 'claude-sonnet-4-6', channel: 'claude', path: '/v1/messages', header: 'x-api-key' },
	{
		id: 'gemini-helium',
		channel: 'antigravity',
		path: '/v1beta/models/gemini-helium:streamGenerateContent',
		header: 'x-goog-api-key',
	},
	{
		id: 'deepseek-v4.1-flash',
		channel: 'deepseek',
		path: '/v1/chat/completions',
		header: 'authorization',
	},
];
async function setup(t: TestContext) {
	const dir = sandbox(t, {
		autoUpdatePiDev: false,
		models: { 'team-alias': { reference: 'google/gemini-helium' } },
	});
	const rows = routes.map((r) => muse(r.id, r.channel));
	rows.push(
		muse('claude-opus-5-6', 'anthropic'),
		muse('gemini-2.5-pro', 'gemini'),
		muse('gemini-heliumx-high', 'gemini'),
		muse('gemini-helium-high', 'gemini', { variants: { high: {} } }),
		muse('gemini-helium-tiered-high', 'gemini'),
		muse('display-alias', 'gemini', { name: 'Gemini Helium(high)' }),
		muse('team-alias', 'gemini'),
		muse('text', 'plugin', { modalities: { input: ['text'] } }),
	);
	const { models, provider } = runtime(dir.directory);
	server(t, rows, [
		{
			slug: 'gpt-5',
			supports_openai_grammar_tools: true,
			supports_search_tool: true,
			supports_reasoning_effort_updates: true,
		},
	]);
	const result = await models.refresh();
	assert.deepEqual([...result.errors], []);
	const get = (id: string) => {
		const model = models.getModel(provider.id, id);
		assert.ok(model, `${id} was not registered`);
		return model;
	};
	return { models, get, rows };
}

function sse(events: unknown[]) {
	const body = events
		.map((event) => {
			const name =
				event && typeof event === 'object' && 'type' in event ? `event: ${event.type}\n` : '';
			return `${name}data: ${JSON.stringify(event)}\n\n`;
		})
		.join('');
	return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
}

const args = { text: 'data' };
const call = { id: 'call_1', name: 'echo', arguments: JSON.stringify(args) };
function reply(path: string, tool = false) {
	if (path.endsWith('/responses')) {
		const item = tool
			? { type: 'function_call', ...call, id: 'fc_1', call_id: call.id }
			: {
					type: 'message',
					role: 'assistant',
					id: 'msg_1',
					content: [{ type: 'output_text', text: 'ok', annotations: [] }],
				};
		return sse([
			{ type: 'response.created', response: { id: 'resp_1' } },
			{
				type: 'response.output_item.added',
				output_index: 0,
				item: tool ? { ...item, arguments: '' } : { ...item, content: [] },
			},
			{
				type: tool ? 'response.function_call_arguments.delta' : 'response.output_text.delta',
				output_index: 0,
				content_index: 0,
				delta: tool ? call.arguments : 'ok',
			},
			{ type: 'response.output_item.done', output_index: 0, item },
			{
				type: 'response.completed',
				response: {
					id: 'resp_1',
					status: 'completed',
					output: [item],
					usage: { input_tokens: 7, output_tokens: 2, total_tokens: 9 },
				},
			},
		]);
	}
	if (path.endsWith('/messages')) {
		return sse([
			{
				type: 'message_start',
				message: {
					id: 'msg_1',
					type: 'message',
					role: 'assistant',
					content: [],
					usage: { input_tokens: 7, output_tokens: 0 },
				},
			},
			{
				type: 'content_block_start',
				index: 0,
				content_block: tool
					? { type: 'tool_use', id: call.id, name: call.name, input: {} }
					: { type: 'text', text: '' },
			},
			{
				type: 'content_block_delta',
				index: 0,
				delta: tool
					? { type: 'input_json_delta', partial_json: call.arguments }
					: { type: 'text_delta', text: 'ok' },
			},
			{ type: 'content_block_stop', index: 0 },
			{
				type: 'message_delta',
				delta: { stop_reason: tool ? 'tool_use' : 'end_turn' },
				usage: { output_tokens: 2 },
			},
			{ type: 'message_stop' },
		]);
	}
	if (path.endsWith(':streamGenerateContent')) {
		return sse([
			{
				candidates: [
					{
						content: {
							role: 'model',
							parts: [tool ? { functionCall: { name: 'echo', args } } : { text: 'ok' }],
						},
						finishReason: 'STOP',
					},
				],
				usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 2, totalTokenCount: 9 },
			},
		]);
	}
	if (path.endsWith('/chat/completions')) {
		const delta = tool
			? {
					tool_calls: [
						{
							index: 0,
							id: call.id,
							type: 'function',
							function: { name: 'echo', arguments: call.arguments },
						},
					],
				}
			: { content: 'ok' };
		return sse([
			{
				choices: [{ index: 0, delta, finish_reason: tool ? 'tool_calls' : 'stop' }],
				usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 },
			},
		]);
	}
	throw new Error(`Unexpected request path ${path}`);
}

function capture(tool = false) {
	const requests: Request[] = [];
	const fetch: typeof globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		requests.push(request);
		return reply(new URL(request.url).pathname, tool);
	};
	return { requests, fetch };
}
for (const route of routes) {
	test(`${route.channel} uses one native request with original ID, tools, image and usage`, async (t) => {
		const { models, get } = await setup(t);
		const { requests, fetch } = capture();
		const stream = models.streamSimple(get(route.id), context, {
			reasoning: 'high',
			fetch,
			maxRetries: 0,
		});
		const text: string[] = [];
		for await (const event of stream) if (event.type === 'text_delta') text.push(event.delta);
		const result = await stream.result();
		assert.equal(result.stopReason, 'stop', result.errorMessage);
		assert.equal(text.join(''), 'ok');
		assert.equal(result.usage.input, 7);
		assert.equal(result.usage.output, 2);
		assert.equal(requests.length, 1);
		const [request] = requests;
		assert.ok(request);
		const url = new URL(request.url);
		assert.equal(url.origin + url.pathname, root + route.path);
		assert.equal(request.method, 'POST');
		assert.equal(
			request.headers.get(route.header),
			route.header === 'authorization' ? `Bearer ${key}` : key,
		);
		const body = (await request.json()) as Record<string, unknown>;
		if (route.header === 'x-goog-api-key') {
			assert.equal(url.searchParams.get('alt'), 'sse');
			assert.partialDeepStrictEqual(body, {
				toolConfig: { functionCallingConfig: { mode: 'VALIDATED' } },
			});
		} else assert.equal(body.model, route.id);
		if (route.channel === 'claude') {
			assert.equal(url.searchParams.get('beta'), 'true');
			assert.deepEqual(body.output_config, { effort: 'high' });
		}
		if (route.channel === 'deepseek') {
			assert.equal(body.reasoning_effort, 'high');
			assert.equal(body.thinking, undefined);
		}
		const payload = JSON.stringify(body);
		assert.ok(payload.includes('YWJj'));
		assert.ok(payload.includes(call.name));
	});

	test(`${route.channel} streams tool arguments and accepts the tool result on the next turn`, async (t) => {
		const { get, models } = await setup(t);
		const model = get(route.id);
		const tool = capture(true);
		const message = await models
			.streamSimple(model, context, { fetch: tool.fetch, maxRetries: 0 })
			.result();
		assert.equal(message.stopReason, 'toolUse', message.errorMessage);
		const block = message.content.find((b) => b.type === 'toolCall');
		assert.ok(block);
		assert.equal(block.name, 'echo');
		assert.deepEqual(block.arguments, args);
		const follow = capture();
		const updated: Context = {
			...context,
			messages: [
				...context.messages,
				message,
				{
					role: 'toolResult',
					toolName: block.name,
					toolCallId: block.id,
					isError: false,
					timestamp: 2,
					content: [{ type: 'text', text: 'tool-returned-value' }],
				},
			],
		};
		const response = await models
			.streamSimple(model, updated, { fetch: follow.fetch, maxRetries: 0 })
			.result();
		assert.equal(response.stopReason, 'stop', response.errorMessage);
		const [request] = follow.requests;
		assert.ok(request);
		const body = await request.text();
		assert.ok(body.includes('tool-returned-value'));
		if (route.header === 'x-goog-api-key') {
			assert.partialDeepStrictEqual(JSON.parse(body), {
				contents: [
					{ parts: [{ functionCall: { id: block.id } }] },
					{ parts: [{ functionResponse: { id: block.id } }] },
				],
			});
		}
	});
}

test('Gemini aliases inherit protocol flags from IDs, display names and explicit references', async (t) => {
	const { models, get } = await setup(t);
	const high = get('gemini-helium-high');
	assert.deepEqual(high.compat, get('gemini-helium').compat);
	assert.deepEqual(get('display-alias').compat, high.compat);
	assert.equal(high.thinkingLevelMap?.low, null);
	assert.equal(get('gemini-heliumx-high').compat, undefined);
	assert.deepEqual(get('team-alias').compat, high.compat);
	for (const [id, budget, thinkingConfig] of [
		['gemini-helium-tiered-high', undefined, { thinkingLevel: 'HIGH' }],
		['team-alias', 1234, { thinkingLevel: 'HIGH' }],
		['gemini-heliumx-high', undefined, { thinkingBudget: -1 }],
		['gemini-2.5-pro', 1234, { thinkingBudget: 1234 }],
	] as const) {
		const { fetch, requests } = capture();
		const result = await models
			.streamSimple(get(id), context, {
				fetch,
				reasoning: 'high',
				thinkingBudgets: { high: budget },
				maxRetries: 0,
			})
			.result();
		assert.equal(result.stopReason, 'stop', result.errorMessage);
		assert.ok(requests[0]?.url.includes(`/models/${id}:`));
		assert.partialDeepStrictEqual(await requests[0]?.json(), {
			generationConfig: { thinkingConfig },
		});
	}
});

test('Claude 5.6 sends per-message effort and strict tools without temperature', async (t) => {
	const { models, get } = await setup(t);
	const { fetch, requests } = capture();
	const result = await models
		.streamSimple(get('claude-opus-5-6'), context, {
			fetch,
			reasoning: 'high',
			temperature: 0.4,
			maxRetries: 0,
		})
		.result();
	assert.equal(result.stopReason, 'stop', result.errorMessage);
	const body = await requests[0]?.json();
	assert.ok(body && typeof body === 'object' && !('temperature' in body));
	assert.partialDeepStrictEqual(body, {
		thinking: { type: 'adaptive' },
		messages: [{ role: 'system', output_config: { effort: 'high' } }],
		tools: [{ name: 'echo', strict: true }],
	});
});

test('Responses flags control the wire format of grammar, tool search and effort updates', async (t) => {
	const grammar: Tool = {
		name: 'patch',
		description: 'Patch a file',
		parameters: { type: 'object', required: ['input'], properties: { input: { type: 'string' } } },
		constrainedSampling: { type: 'grammar', variants: { openai_regex: '[a-z]+' } },
	};
	const ctx: Context = {
		messages: [
			{ role: 'system', content: 'Help', timestamp: 0, toolsAdded: [grammar] },
			...context.messages,
			{ role: 'system', content: 'Another tool', timestamp: 2, toolsAdded: context.tools },
			{ role: 'user', content: 'Edit', timestamp: 3 },
		],
	};
	const { models, get } = await setup(t);
	const { fetch, requests } = capture();
	const result = await models
		.streamSimple(get('gpt-5'), ctx, { fetch, reasoning: 'high', maxRetries: 0 })
		.result();
	assert.equal(result.stopReason, 'stop', result.errorMessage);
	assert.partialDeepStrictEqual(await requests[0]?.json(), {
		tools: [{ type: 'custom', name: grammar.name }],
		input: [
			{ type: 'tool_search_call' },
			{ type: 'tool_search_output' },
			{ type: 'configuration_update', reasoning: { effort: 'high' } },
		],
	});
});

test('cross-model history is converted by Pi and an old or unsupported model never sends a request', async (t) => {
	const { models, get, rows } = await setup(t);
	const model = get('gpt-5');
	const assistant = await models.streamSimple(model, context, { fetch: capture().fetch }).result();
	const next = capture();
	const reply = await models
		.streamSimple(
			get('claude-sonnet-4-6'),
			{
				messages: [...context.messages, assistant, { role: 'user', content: 'next', timestamp: 3 }],
			},
			{ fetch: next.fetch },
		)
		.result();
	assert.equal(reply.stopReason, 'stop', reply.errorMessage);
	assert.partialDeepStrictEqual(await next.requests[0]?.json(), {
		messages: [{ role: 'assistant', content: [{ type: 'text', text: 'ok' }] }],
	});
	const fail = capture();
	const rejected = await models.streamSimple(get('text'), context, { fetch: fail.fetch }).result();
	assert.equal(rejected.stopReason, 'error');
	rows.shift();
	const nextSync = Date.now() + 30_000;
	t.mock.method(Date, 'now', () => nextSync);
	await models.refresh();
	const stale = await models.streamSimple(model, context, { fetch: fail.fetch }).result();
	assert.equal(stale.stopReason, 'error');
	assert.equal(fail.requests.length, 0);
});

test('native errors and cancellation do not retry on another protocol', async (t) => {
	const { models, get } = await setup(t);
	const upstreamError = 'route unavailable';
	let calls = 0;
	const result = await models
		.streamSimple(get('gpt-5'), context, {
			maxRetries: 0,
			fetch: async () => {
				calls++;
				return Response.json({ error: { message: upstreamError } }, { status: 400 });
			},
		})
		.result();
	assert.equal(result.stopReason, 'error');
	assert.ok(result.errorMessage?.includes(upstreamError));
	assert.equal(calls, 1);
	const signal = AbortSignal.abort();
	const abort = await models
		.streamSimple(get('gpt-5'), context, {
			signal,
			fetch: async () => {
				calls++;
				throw new Error('unexpected');
			},
		})
		.result();
	assert.equal(abort.stopReason, 'aborted');
	assert.equal(calls, 1);
});
