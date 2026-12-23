import { describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import { contributionFactory, testScope } from './plugin-fixture';
import type { Endpoint, Logger, SynaxContributionHostContext } from '@synax-ai/sdk';
import anthropicPlugin from '../endpoint-anthropic/src';
import openAIPlugin from '../endpoint-openai/src';

const normalizedResponse = {
  id: 'response_fixture',
  created: 0,
  model: 'fixture-model',
  choices: [{
    index: 0,
    finishReason: 'stop',
    message: { role: 'assistant', content: [{ type: 'text', text: 'fixture response' }] },
  }],
  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
} as any;

describe('local Endpoint fixtures', () => {
  test('Anthropic endpoint boots at Host mount root and combines Host/request cancellation', async () => {
    const host = endpointHost('anthropic-endpoint');
    const endpoint = await contributionFactory(anthropicPlugin, 'endpoint')({}, host.context);
    expect(endpoint.basePath).toBe('/');
    await expect(contributionFactory(anthropicPlugin, 'endpoint')({ basePath: '/forbidden' }, host.context)).rejects.toThrow('options.basePath');

    let observedSignal: AbortSignal | undefined;
    const app = new Hono();
    endpoint.registerRoutes(app, endpointContext(host.logs, (request: any) => {
      observedSignal = request.abortSignal;
      return normalizedResponse;
    }));
    const response = await app.request('/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer request-secret' },
      body: JSON.stringify({ model: 'fixture-model', messages: [{ role: 'user', content: 'private body' }] }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ type: 'message', model: 'fixture-model' });
    expect(observedSignal?.aborted).toBe(false);
    expect(host.logs.join('\n')).not.toContain('private body');
    expect(host.logs.join('\n')).not.toContain('request-secret');
    host.abort();
    expect(observedSignal?.aborted).toBe(true);
  });

  test('OpenAI endpoint boots both /v1 routes without duplicate prefixes', async () => {
    const host = endpointHost('openai-endpoint');
    const endpoint = await contributionFactory(openAIPlugin, 'endpoint')({}, host.context);
    const app = new Hono();
    endpoint.registerRoutes(app, endpointContext(host.logs, () => normalizedResponse));

    const chat = await app.request('/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'fixture-model', messages: [{ role: 'user', content: 'hello' }] }),
    });
    expect(chat.status).toBe(200);
    expect(await chat.json()).toMatchObject({ object: 'chat.completion', model: 'fixture-model' });

    const responses = await app.request('/v1/responses', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'fixture-model', input: 'hello' }),
    });
    expect(responses.status).toBe(200);
    expect(await responses.json()).toMatchObject({ object: 'response', model: 'fixture-model' });

    expect((await app.request('/v1/v1/chat/completions', { method: 'POST' })).status).toBe(404);
  });

  test('early stream consumer exit aborts the Endpoint invocation and closes its generator', async () => {
    const host = endpointHost('stream-endpoint');
    const endpoint = await contributionFactory(openAIPlugin, 'endpoint')({}, host.context);
    let closed = false;
    let invocationSignal: AbortSignal | undefined;
    const app = new Hono();
    const context = endpointContext(host.logs, () => normalizedResponse);
    context.language.stream = async function* (request: any) {
      invocationSignal = request.abortSignal;
      try {
        yield { type: 'stream-start' } as any;
        yield { type: 'text-delta', id: 'text-1', delta: 'chunk' } as any;
        await new Promise<void>((resolve) => request.abortSignal.addEventListener('abort', () => resolve(), { once: true }));
      } finally {
        closed = true;
      }
    };
    endpoint.registerRoutes(app, context);
    const response = await app.request('/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'fixture-model', messages: [], stream: true }),
    });
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel('consumer exited');
    await Bun.sleep(10);
    expect(invocationSignal?.aborted).toBe(true);
    expect(closed).toBe(true);
  });
});

function endpointHost(instanceId: string) {
  const scope = testScope().createChild('endpoint-host');
  const logs: string[] = [];
  const logger = new Proxy({}, {
    get: (_target, property) => (...args: unknown[]) => logs.push(`${String(property)} ${args.map(String).join(' ')}`),
  }) as Logger;
  const context: SynaxContributionHostContext<Endpoint> = {
    instanceId,
    logger,
    signal: scope.signal,
    abort: (reason) => scope.abort(reason),
    dispose: (_value, reason) => scope.close(reason),
    defer: (dispose, label) => scope.defer(dispose, label),
    acquire: (acquire, dispose, label) => scope.acquire(acquire, dispose, label),
  };
  return { context, logs, abort: () => scope.abort(new Error('Host closed')) };
}

function endpointContext(logs: string[], generate: (request: unknown) => unknown): any {
  const logger = new Proxy({}, {
    get: (_target, property) => (...args: unknown[]) => logs.push(`${String(property)} ${args.map(String).join(' ')}`),
  }) as Logger;
  return {
    logger,
    language: {
      generate: async (request: unknown) => generate(request),
      stream: async function* () {},
    },
    embedding: {}, image: {}, speech: {}, video: {},
    models: () => [],
    caller: () => ({ id: 'fixture-caller' }),
  };
}
