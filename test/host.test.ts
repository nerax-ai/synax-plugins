import { afterEach, describe, expect, test } from 'bun:test';
import { contributionFactory, testScope } from './plugin-fixture';
import type { Logger, Provider, SynaxContributionHostContext } from '@synax-ai/sdk';
import anthropicPlugin from '../provider-anthropic/src';
import openAIChatPlugin from '../provider-openai-chat/src';
import openAIResponsesPlugin from '../provider-openai-responses/src';

const servers: Array<ReturnType<typeof Bun.serve>> = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

const providers = [
  {
    name: 'anthropic',
    plugin: anthropicPlugin,
    basePath: '',
    path: '/v1/messages',
    response: {
      id: 'msg_fixture', type: 'message', role: 'assistant', model: 'fixture',
      content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  },
  {
    name: 'openai-chat',
    plugin: openAIChatPlugin,
    basePath: '/v1',
    path: '/v1/chat/completions',
    response: {
      id: 'chat_fixture', object: 'chat.completion', created: 0, model: 'fixture',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    },
  },
  {
    name: 'openai-responses',
    plugin: openAIResponsesPlugin,
    basePath: '/v1',
    path: '/v1/responses',
    response: {
      id: 'resp_fixture', object: 'response', created_at: 0, model: 'fixture', status: 'completed',
      output: [{ id: 'item_1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'ok' }] }],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    },
  },
] as const;

describe('Host-owned Provider resources', () => {
  for (const fixture of providers) {
    test(`${fixture.name} only fetches candidates explicitly and limits response fields`, async () => {
      const host = new HostHarness('models');
      const seen: string[] = [];
      const server = Bun.serve({
        port: 0,
        fetch(req) {
          seen.push(
            req.method +
              ' ' +
              new URL(req.url).pathname +
              ' ' +
              (req.headers.get('authorization') ?? req.headers.get('x-api-key')),
          );
          return Response.json({
            data: [
              { id: 'test/model', display_name: 'Test', apiKey: 'private', context_window: 8000, max_output_tokens: 512 },
              { id: 'unknown' },
              {
                id: 'z-ai/glm-5.3', context_length: 1048576,
                architecture: { input_modalities: ['text'], output_modalities: ['text'] },
                top_provider: { max_completion_tokens: 943718 },
                supported_parameters: ['tools', 'reasoning', 'temperature', 'structured_outputs'],
                capabilities: { temperature: false },
              },
            ],
          });
        },
      });
      servers.push(server);
      try {
        const p = await contributionFactory(fixture.plugin, 'provider')(
          { apiKey: 'fixture-key', baseURL: `http://127.0.0.1:${server.port}${fixture.basePath}` },
          host.context,
        );
        expect(seen).toHaveLength(0);
        const items = await p.language!.models();
        expect(seen).toEqual(['GET /v1/models ' + (fixture.name === 'anthropic' ? 'fixture-key' : 'Bearer fixture-key')]);
        expect(items[0]).toMatchObject({ id: 'test/model', name: 'Test', limits: { context: 8000, output: 512 } });
        expect(items[1].limits).toBeUndefined();
        expect(items[2]).toMatchObject({
          limits: { context: 1048576, output: 943718 },
          modalities: { input: ['text'], output: ['text'] },
          capabilities: { tools: true, reasoning: true, temperature: false, jsonSchema: true },
        });
        expect(items[2].capabilities?.streaming).toBeUndefined();
        expect(JSON.stringify(items)).not.toContain('private');
      } finally {
        await host.close();
      }
    });

    test(`${fixture.name} acquires one transport, uses local fixture, and closes with Host`, async () => {
      const requests: string[] = [];
      const server = Bun.serve({
        port: 0,
        fetch(request) {
          requests.push(new URL(request.url).pathname);
          return Response.json(fixture.response);
        },
      });
      servers.push(server);
      const host = new HostHarness(`fixture-${fixture.name}`);
      const provider = await contributionFactory(fixture.plugin, 'provider')({
        apiKey: 'sk-secret-value',
        baseURL: `http://127.0.0.1:${server.port}${fixture.basePath}`,
      }, host.context);
      expect(host.acquireCount).toBe(1);
      const response = await provider.language!.generate({ model: 'fixture', messages: [{ role: 'user', content: [{ type: 'text', text: 'private prompt' }] }] });
      expect(JSON.stringify(response.choices[0]?.message.content)).toContain('ok');
      expect(requests).toEqual([fixture.path]);
      expect(host.logs.join('\n')).not.toContain('sk-secret-value');
      expect(host.logs.join('\n')).not.toContain('private prompt');
      await host.close();
      expect(host.disposeCount).toBe(1);
      await expect(provider.language!.generate({ model: 'fixture', messages: [] })).rejects.toMatchObject({ name: 'AbortError' });
    });
  }

  test('discovery limits pagination, rejects redirects, invalid bodies and cancellation without logging credentials', async () => {
    const host = new HostHarness('pages');
    let mode = 'paged';
    let hits = 0;
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        hits++;
        if (mode === 'redirect') return new Response(null, { status: 302, headers: { Location: '/elsewhere' } });
        if (mode === 'bad') return new Response('secret-echo');
        if (mode === 'large') return new Response(' '.repeat(2_000_010));
        if (mode === 'cycle' || !new URL(req.url).search)
          return Response.json({ data: [{ id: 'a' }], has_more: true, last_id: 'a/b' });
        return Response.json({ data: [{ id: new URL(req.url).searchParams.get('after_id') }] });
      },
    });
    servers.push(server);
    try {
      const p = await contributionFactory(anthropicPlugin, 'provider')(
        { apiKey: 'secret-echo', baseURL: 'http://127.0.0.1:' + server.port },
        host.context,
      );
      expect((await p.language!.models()).map((m) => m.id)).toEqual(['a', 'a/b']);
      mode = 'redirect';
      await expect(p.language!.models()).rejects.toThrow();
      expect(hits).toBe(3);
      for (mode of ['bad', 'cycle', 'large']) await expect(p.language!.models()).rejects.toThrow();
      await expect(p.language!.models(AbortSignal.abort())).rejects.toBeDefined();
      expect(host.logs.join('')).not.toContain('secret-echo');
    } finally {
      await host.close();
    }
  });

  test('invalid sensitive configuration fails before any request', async () => {
    let requestCount = 0;
    const server = Bun.serve({ port: 0, fetch: () => { requestCount++; return Response.json({}); } });
    servers.push(server);
    const host = new HostHarness('invalid');
    const factory = contributionFactory(openAIChatPlugin, 'provider');
    await expect(factory({ apiKey: '', baseURL: `http://127.0.0.1:${server.port}/v1` }, host.context)).rejects.toThrow('options.apiKey: options.min_length');
    expect(host.acquireCount).toBe(0);
    await expect(factory({ apiKey: 'secret', baseURL: 'http://10.0.0.1/v1' }, host.context)).rejects.toThrow('HTTPS');
    expect(host.acquireCount).toBe(1);
    expect(requestCount).toBe(0);
  });

  test('manual discovery follows only provider pagination, rejects malformed responses and honors deadlines', async () => {
    const host = new HostHarness('pages');
    const seen: string[] = [];
    const server = Bun.serve({
      hostname: '127.0.0.1', port: 0,
      async fetch(request) {
        seen.push(new URL(request.url).search);
        switch (seen.length) {
          case 1: return Response.json({ data: [{id:'a/b', input_modalities:['text', 'image']}], has_more:true, last_id:'a/b' });
          case 2: return Response.json({ data: [{id:'b', output_modalities:['unrecognized']}], has_more:false });
          case 3: return Response.json({ data: [{id:'a'}, {id:'a'}] });
          case 4: return Response.json({ data: [{id:'fixture-private'}] });
          case 5: return Response.redirect('http://127.0.0.1:' + new URL(request.url).port + '/other');
          default: await Bun.sleep(200); return Response.json({data:[]});
        }
      },
    });
    servers.push(server);
    try {
      const p = await contributionFactory(anthropicPlugin, 'provider')(
        { apiKey: 'fixture-private', baseURL: 'http://127.0.0.1:' + server.port }, host.context,
      );
      const lang = p.language!;
      const rows = await lang.models();
      expect(seen).toEqual(['', '?after_id=a%2Fb']);
      expect(rows[0].modalities).toEqual({input:['text','image']});
      expect(rows[1].modalities).toBeUndefined();
      await expect(lang.models()).rejects.toThrow('Invalid model list');
      await expect(lang.models()).rejects.toThrow('Invalid model list');
      await expect(lang.models()).rejects.toThrow('Model discovery failed');
      expect(seen).toHaveLength(5);
      await expect(lang.models(AbortSignal.timeout(40))).rejects.toBeDefined();
      expect(host.logs.join(' ')).not.toContain('fixture-private');
    } finally {
      await host.close();
    }
  });

  test('Host abort cancels an in-flight Provider request', async () => {
    let observedAbort = false;
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) return resolve();
          request.signal.addEventListener('abort', () => { observedAbort = true; resolve(); }, { once: true });
          setTimeout(resolve, 2_000);
        });
        return Response.json({});
      },
    });
    servers.push(server);
    const host = new HostHarness('abort');
    const provider = await contributionFactory(openAIChatPlugin, 'provider')(
      { apiKey: 'secret', baseURL: `http://127.0.0.1:${server.port}/v1` },
      host.context,
    );
    const pending = provider.language!.generate({ model: 'fixture', messages: [] });
    await Bun.sleep(20);
    host.abort(new Error('Host generation revoked'));
    await expect(pending).rejects.toBeDefined();
    await host.close();
    expect(observedAbort || host.context.signal.aborted).toBe(true);
    expect(host.logs.join('\n')).not.toContain('Host generation revoked');
  });
});

class HostHarness {
  readonly scope = testScope().createChild('provider-host');
  readonly logs: string[] = [];
  acquireCount = 0;
  disposeCount = 0;
  readonly context: SynaxContributionHostContext<Provider>;

  constructor(instanceId: string) {
    const logger = new Proxy({}, {
      get: (_target, property) => (...args: unknown[]) => this.logs.push(`${String(property)} ${args.map(String).join(' ')}`),
    }) as Logger;
    this.context = {
      instanceId,
      logger,
      signal: this.scope.signal,
      abort: (reason) => this.abort(reason),
      dispose: (_value, reason) => this.scope.close(reason),
      defer: (disposer, label) => this.scope.defer(disposer, label),
      acquire: async <T>(acquire: (signal: AbortSignal) => T | Promise<T>, dispose: (resource: T) => void | Promise<void>) => {
        this.acquireCount++;
        return this.scope.acquire(acquire, async (resource) => { this.disposeCount++; await dispose(resource); });
      },
    };
  }

  abort(reason?: unknown): void { this.scope.abort(reason); }

  async close(): Promise<void> {
    await this.scope.close(new Error('Host closed'));
  }
}
