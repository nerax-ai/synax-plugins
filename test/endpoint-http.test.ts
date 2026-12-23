import { StreamDecoder } from '../provider-openai-chat/src/streaming';
import { afterEach, describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import { Synax } from '@synax-ai/core';
import { GatewayRejectionError, type GatewayEvent, type GatewayRejection, type LanguageRequest, type LanguageResponse, type LanguageStreamPart, type Logger, type Provider, type ResourceLeaseHook } from '@synax-ai/sdk';
import { createChatCompletionsEndpoint } from '../endpoint-openai/src/chat';
import { createResponsesEndpoint } from '../endpoint-openai/src/responses';
import { createAnthropicEndpoint } from '../endpoint-anthropic/src';
import { createOpenAIEndpoint } from '../endpoint-openai/src';
import { encodeRequest as encodeChat } from '../provider-openai-chat/src/request';
import { encodeRequest as encodeResponses } from '../provider-openai-responses/src/request';
import { testScope } from './plugin-fixture';

export const routes = [
  { name: 'chat', path: '/v1/chat/completions', request: { model: 'fixture', messages: [{ role: 'user', content: 'hello' }] } },
  { name: 'responses', path: '/v1/responses', request: { model: 'fixture', input: 'hello' } },
  { name: 'anthropic', path: '/v1/messages', request: { model: 'fixture', messages: [{ role: 'user', content: 'hello' }], max_tokens: 32 } },
] as const;
type Route = typeof routes[number];
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });

async function host(route: Route, options: {
  rejection?: GatewayRejection;
  generate?: (request: LanguageRequest) => Promise<LanguageResponse>;
  stream?: (request: LanguageRequest) => AsyncGenerator<LanguageStreamPart, void, unknown>;
  resourceLeases?: ResourceLeaseHook[];
} = {}) {
  const logs: string[] = [];
  const events: GatewayEvent[] = [];
  const logger: Logger = {
    debug: (...args) => { logs.push(args.join(' ')); }, info() {}, warn() {},
    error: (...args) => { logs.push(args.join(' ')); },
    scope() { return this; }, withContext() { return this; },
  };
  let executions = 0;
  const provider: Provider = { id: 'mock', name: 'mock', language: {
    async generate(request) {
      executions++;
      if (options.generate) return options.generate(request);
      return { id: 'fixture-response', created: 0, model: request.model, choices: [{ index: 0, message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }, finishReason: 'stop' }] };
    },
    async *stream(request) { executions++; if (options.stream) yield* options.stream(request); },
    async models() { return []; },
  } };
  const synax = new Synax({ logger, providers: [provider], groups: [{ id: 'fixture', members: [{ provider: 'mock', model: 'mock-model' }] }],
    policies: options.rejection ? [() => ({ rejection: options.rejection! })] : [],
    resourceLeases: options.resourceLeases, recorders: [(event) => { events.push(event); }],
  });
  const scope = testScope().createChild(`http-${route.name}`);
  const contributionHost = { instanceId: 'fixture', logger, signal: scope.signal, abort: (reason?: unknown) => scope.abort(reason),
    dispose: (_value: unknown, reason?: unknown) => scope.close(reason),
    defer: scope.defer.bind(scope), acquire: scope.acquire.bind(scope) };
  const endpoint = route.name === 'chat' ? createChatCompletionsEndpoint(scope.signal)
    : route.name === 'responses' ? createResponsesEndpoint(scope.signal)
    : createAnthropicEndpoint({}, contributionHost);
  const context = { logger, language: synax.language, models: () => synax.listModels() };
  const app = new Hono();
  endpoint.registerRoutes(app, context);
  if (route.name !== 'anthropic') createOpenAIEndpoint({}, contributionHost).registerRoutes(new Hono(), context);
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch });
  cleanups.push(async () => { await scope.close(); await synax.close(); await server.stop(true); });
  return { logs, events, scope, executions: () => executions,
    request: (stream = false, signal?: AbortSignal, body: object = route.request) => fetch(`http://127.0.0.1:${server.port}${route.path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer private-request-token' }, body: JSON.stringify({ ...body, stream }), signal }),
  };
}

for (const route of [routes[0], routes[1]]) {
  const payload = (format: object) => route.name === 'chat'
    ? { ...route.request, response_format: format }
    : { ...route.request, text: { format } };

  test(`${route.name}: structured output survives both provider encodings`, async () => {
    const requests: LanguageRequest[] = [];
    const fixture = await host(route, { generate: async (request) => {
      requests.push(request);
      return { id: 'ok', model: request.model, created: 0, choices: [{ index: 0, finishReason: 'stop',
        message: { role: 'assistant', content: [{ type: 'text', text: '{"ok":true}' }] } }] };
    } });
    const spec = { name: 'verification', description: 'Check', strict: false,
      schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false } };
    const chat = { type: 'json_schema' as const, json_schema: spec };
    const responses = { type: 'json_schema' as const, ...spec };
    for (const [input, chatFormat, responsesFormat] of [
      [route.name === 'chat' ? chat : responses, chat, responses],
      [{ type: 'json_object' }, { type: 'json_object' }, { type: 'json_object' }],
    ] as const) {
      const response = await fixture.request(false, undefined, payload(input));
      await response.text();
      expect(response.status).toBe(200);
      const request = requests.at(-1)!;
      expect(encodeChat(request).response_format).toEqual(chatFormat);
      expect(encodeResponses(request).text?.format).toEqual(responsesFormat);
    }
  });

  test(`${route.name}: malformed structured output fails before inference`, async () => {
    const fixture = await host(route);
    for (const invalid of [{ type: 'json_schema' }, { type: 'unknown' }]) {
      const response = await fixture.request(true, undefined, payload(invalid));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { type: 'invalid_request_error' } });
    }
    expect(fixture.executions()).toBe(0);
  });
}

describe('real HTTP: external Policy → Synax → official endpoint', () => {
  for (const route of routes) {
    test(`${route.name}: text and image parts survive HTTP decoding and Synax dispatch`, async () => {
      let captured: LanguageRequest | undefined;
      const fixture = await host(route, { generate: async (request) => {
        captured = request;
        return { id: 'ok', model: request.model, created: 0, choices: [] };
      } });
      const text = { type: route.name === 'responses' ? 'input_text' : 'text', text: 'look here' };
      const image = route.name === 'anthropic' ? { type: 'image', source: { type: 'url', url: 'https://example.invalid/photo.png' } }
        : route.name === 'responses' ? { type: 'input_image', image_url: 'https://example.invalid/photo.png' }
        : { type: 'image_url', image_url: { url: 'https://example.invalid/photo.png' } };
      const messages = [{ role: 'user', content: [text, image] }];
      const response = await fixture.request(false, undefined, { model: 'fixture', ...(route.name === 'responses' ? { input: messages } : { messages }) });
      expect(response.status).toBe(200);
      await response.text();
      expect(captured?.messages[0]?.content).toEqual([{ type: 'text', text: 'look here' }, { type: 'file', data: 'https://example.invalid/photo.png', mediaType: 'image/jpeg' }]);
    });

    for (const cancelBy of ['client', 'host'] as const) {
      test(`${route.name}: ${cancelBy} cancellation releases every lease once without a success terminal`, async () => {
        const calls: string[] = [];
        let resolved!: () => void;
        const released = new Promise<void>((resolve) => { resolved = resolve; });
        const fixture = await host(route, {
          resourceLeases: [(context) => ({ kind: 'allow', lease: {
            release(reason) { calls.push(`${context.scope}:${reason}`); },
            finalize() { if (context.scope === 'request') resolved(); },
          } })],
          stream: async function* (request) {
            try {
              yield { type: 'text-delta', id: 'text', delta: 'partial' };
              await new Promise<void>((resolve) => {
                if (request.abortSignal?.aborted) return resolve();
                request.abortSignal?.addEventListener('abort', () => resolve(), { once: true });
              });
              request.abortSignal?.throwIfAborted();
            } finally { calls.push('provider:closed'); }
          },
        });
        const controller = new AbortController();
        const response = await fixture.request(true, controller.signal);
        const reader = response.body!.getReader();
        const first = await reader.read();
        expect(new TextDecoder().decode(first.value)).toContain('partial');
        if (cancelBy === 'client') controller.abort();
        else fixture.scope.abort(new DOMException('private-cancel-reason', 'AbortError'));
        const remainder = await reader.read().catch(() => ({ done: true, value: undefined }));
        expect(remainder.done).toBe(true);
        await Promise.race([released, new Promise((_, reject) => setTimeout(() => reject(new Error('lease cleanup timeout')), 1500))]);
        expect(calls.filter((call) => call.startsWith('request:'))).toHaveLength(1);
        expect(calls.filter((call) => call.startsWith('stream:'))).toHaveLength(1);
        expect(calls.filter((call) => call.startsWith('attempt:'))).toHaveLength(1);
        expect(calls.filter((call) => call === 'provider:closed')).toHaveLength(1);
        expect(fixture.events.filter((event) => event.type === 'request:end')).toHaveLength(1);
        expect(fixture.logs.join('\n')).not.toContain('private-cancel-reason');
      });
    }
    for (const kind of ['throttle', 'capacity_exceeded'] as const) {
      for (const [retryAfterMs, header] of [[1250, '2'], [0, '0'], [-1, null], [Number.NaN, null], [Number.POSITIVE_INFINITY, null], ['123', null]] as const) {
        test(`${route.name} ${kind} retryAfterMs=${retryAfterMs}`, async () => {
          const fixture = await host(route, { rejection: { kind, reason: 'capacity reached', retryAfterMs: retryAfterMs as number } });
          const response = await fixture.request();
          expect(response.status).toBe(kind === 'throttle' ? 429 : 503);
          expect(response.headers.get('retry-after')).toBe(header);
          const body = await response.json();
          expect(body.error.message).toBe('capacity reached');
          expect(fixture.executions()).toBe(0);
          expect(fixture.events.filter((event) => event.type === 'request:end')).toHaveLength(1);
        });
      }
      test(`${route.name}: a stream rejection before first output retains HTTP status and Retry-After`, async () => {
        const fixture = await host(route, { rejection: { kind, reason: 'capacity reached', retryAfterMs: 1250 } });
        const response = await fixture.request(true);
        expect(response.status).toBe(kind === 'throttle' ? 429 : 503);
        expect(response.headers.get('retry-after')).toBe('2');
        expect(response.headers.get('content-type')).toContain('application/json');
        expect((await response.json()).error.message).toBe('capacity reached');
        expect(fixture.executions()).toBe(0);
      });
    }

    test(`${route.name}: unknown failures are sanitized, and pre-header stream failures are HTTP errors`, async () => {
      const fixture = await host(route, { generate: async () => { throw new Error('apiKey=secret-internal prompt=private'); }, stream: async function* () { throw new Error('apiKey=secret-internal prompt=private'); } });
      for (const stream of [false, true]) {
        const response = await fixture.request(stream);
        expect(response.status).toBe(500);
        expect(response.headers.get('retry-after')).toBeNull();
        const body = await response.text();
        expect(body).not.toContain('secret-internal');
        expect(body).not.toContain('private');
        expect(body).toContain('Internal Server Error');
      }
      expect(fixture.logs.join('\n')).not.toContain('secret-internal');
      expect(fixture.logs.join('\n')).not.toContain('private-request-token');
    });

    test(`${route.name}: after first output, error ends SSE without new headers or success terminal`, async () => {
      const fixture = await host(route, { stream: async function* () {
        yield { type: 'text-delta', id: 'text', delta: 'partial' };
        throw new GatewayRejectionError({ kind: 'capacity_exceeded', reason: 'apiKey=secret-stream', retryAfterMs: 1250 });
      } });
      const response = await fixture.request(true);
      expect(response.status).toBe(200);
      expect(response.headers.get('retry-after')).toBeNull();
      expect(response.headers.get('content-type')).toContain('text/event-stream');
      const text = await response.text();
      expect(text).toContain('partial');
      expect(text).not.toContain('secret-stream');
      if (route.name === 'chat') { expect(text.match(/\[DONE\]/g)).toHaveLength(1); expect(text.match(/"error":/g)).toHaveLength(1); }
      if (route.name === 'responses') { expect(text.match(/event: response.failed/g)).toHaveLength(1); expect(text).not.toContain('event: response.completed'); }
      if (route.name === 'anthropic') { expect(text.match(/event: error/g)).toHaveLength(1); expect(text).not.toContain('event: message_stop'); }
      expect(fixture.events.filter((event) => event.type === 'request:end')).toHaveLength(1);
    });
  }
});


test('chat streams opt in to a usage-only trailer after the tool call and before DONE', async () => {
  const route = routes[0];
  const api = await host(route, { async *stream() {
    yield { type: 'tool-input-start', id: 'call', toolName: 'read' };
    yield { type: 'tool-input-delta', id: 'call', delta: '{}' };
    yield { type: 'tool-input-end', id: 'call' };
    yield { type: 'finish', finishReason: 'tool-calls', usage: {
      inputTokens: { total: 12, noCache: 8, cacheRead: 4, cacheWrite: undefined },
      outputTokens: { total: 3, reasoning: 1 },
    } };
  } });
  for (const enabled of [undefined, false, true]) {
    const response = await api.request(true, undefined, { ...route.request,
      stream_options: enabled === undefined ? undefined : { include_usage: enabled } });
    const frames = (await response.text()).trim().split('\n\n').map(line => line.slice(6));
    expect(frames.pop()).toBe('[DONE]');
    const chunks = frames.map(frame => JSON.parse(frame));
    expect(chunks.filter(c => c.usage)).toHaveLength(enabled ? 1 : 0);
    if (!enabled) continue;
    expect(chunks.at(-2).choices[0].finish_reason).toBe('tool_calls');
    expect(chunks.at(-1)).toMatchObject({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } });
    const decoder = new StreamDecoder();
    for (const frame of frames) Array.from(decoder.decode(frame));
    expect([...decoder.finish()][0]).toMatchObject({ type: 'finish', finishReason: 'tool-calls',
      usage: { inputTokens: { total: 12, noCache: 8, cacheRead: 4 }, outputTokens: { total: 3, reasoning: 1 } } });
  }
});

test('chat usage distinguishes missing totals from a reported zero', async () => {
  const route = routes[0];
  for (const total of [undefined, 0]) {
    const api = await host(route, { async *stream() {
      yield { type: 'finish', finishReason: 'stop', usage: {
        inputTokens: { total, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 0, reasoning: undefined },
      } };
    } });
    const response = await api.request(true, undefined, { ...route.request, stream_options: { include_usage: true } });
    const raw = await response.text();
    expect(raw).toContain('[DONE]');
    expect(raw.includes('"total_tokens":0')).toBe(total === 0);
  }
});
