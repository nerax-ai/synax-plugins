import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PluginRegistry, createMemoryPluginRuntimeDomain, MemoryPluginSecretsBackend, type DeclarativePlugin } from '@nerax-ai/plugin';
import { createServer, FileConfigStore, type EndpointConfig } from '@synax-ai/server';
import type { LanguageStreamPart } from '@synax-ai/sdk';
import type { Contract } from './openapi-extensions';
import Ajv2020 from 'ajv/dist/2020';

type Observation = { path: string; method: string; status: number; body: unknown };

export function assertDeploymentObservations(contract: Contract, observations: Observation[]): void {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  for (const { path, method, status, body } of observations) {
    const schema = contract.paths[path]?.[method]?.responses[String(status)]?.content['application/json']?.schema;
    assert(schema, `missing response schema: ${method} ${path} ${status}`);
    const validate = ajv.compile({ ...schema, components: contract.components });
    assert(validate(body), `schema mismatch: ${method} ${path} ${status}: ${JSON.stringify(validate.errors)}`);
  }
}

/** Also copied to the independent tarball consumer. Only public package APIs;
 * real official plugin setup/factories, no replacement Endpoint or Host router. */
export async function verifyServerDeployment(
  plugins: DeclarativePlugin[],
  deployment: { endpoints: EndpointConfig[] },
  contract: Contract,
) {
  const root = await mkdtemp(join(tmpdir(), 'synax-endpoint-deployment-'));
  const runtimeDomainId = `deployment:${crypto.randomUUID()}`;
  const registry = new PluginRegistry({ domain: createMemoryPluginRuntimeDomain({
    runtimeDomainId, root: join(root, 'registry'), secretsBackend: new MemoryPluginSecretsBackend(runtimeDomainId),
  }) });
  let host: Awaited<ReturnType<typeof createServer>> | undefined;
  let socket: ReturnType<typeof Bun.serve> | undefined;
  const observations: Observation[] = [];
  const logger = { debug() {}, info() {}, warn() {}, error() {}, scope() { return this; }, withContext() { return this; } };
  let providerCalls = 0;
  try {
    await registry.start();
    for (const plugin of plugins) {
      const mutation = await registry.register(plugin, { enabled: true });
      assert(mutation.accepted, 'official Endpoint registration rejected');
      assert.equal((await mutation.operation.wait()).status, 'succeeded');
    }
    const store = new FileConfigStore(join(root, 'config.json'));
    await store.updateConfig({
      ...deployment, appName: `deployment-${crypto.randomUUID()}`,
      pluginRuntime: { runtimeDomainId, profileId: 'fixture' },
      groups: ['fixture', 'blocked'].map((id) => ({ id, members: [{ provider: 'mock', model: 'mock-model' }] })),
      authorization: { groups: { blocked: { allowUnknown: false } } },
    });
    host = await createServer({ configStore: store, registry, registryOwnership: 'borrowed', logger });
    await host.synax.addProvider({ id: 'mock', name: 'mock', language: {
      async generate(request) {
        providerCalls++;
        return { id: 'reply', created: 0, model: request.model, choices: [{ index: 0, message: { role: 'assistant', content: [{ type: 'text', text: 'deployment-ok' }] }, finishReason: 'stop' }] };
      },
      async *stream(): AsyncGenerator<LanguageStreamPart, void, unknown> {
        providerCalls++;
        yield { type: 'text-delta', id: 'text', delta: 'deployment-ok' };
        yield { type: 'finish', finishReason: 'stop', usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, reasoning: undefined } } };
      },
      async models() { return []; },
    } });
    socket = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: host.app.fetch });
    const origin = `http://127.0.0.1:${socket.port}`;
    for (const [path, methods] of Object.entries(contract.paths)) for (const method of Object.keys(methods)) {
      const requestBody = path.endsWith('/responses')
        ? { model: 'fixture', input: 'hello' }
        : { model: 'fixture', messages: [{ role: 'user', content: 'hello' }] };
      const send = (body: object) => fetch(`${origin}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5_000) });
      const response = method === 'get' ? await fetch(`${origin}${path}`, { signal: AbortSignal.timeout(5_000) }) : await send(requestBody);
      assert.equal(response.status, 200, `${method} ${path}`);
      const body: unknown = await response.json();
      observations.push({ path, method, status: response.status, body });
      assert(JSON.stringify(body).includes(method === 'get' ? 'fixture' : 'deployment-ok'), path);
      if (method === 'get') continue;
      const stream = await send({ ...requestBody, stream: true });
      assert.equal(stream.status, 200, path);
      assert(stream.headers.get('content-type')?.includes('text/event-stream'), path);
      const text = await stream.text();
      assert(text.includes('deployment-ok'), path);
      const terminal = path.endsWith('/messages') ? 'event: message_stop' : path.endsWith('/responses') ? 'event: response.completed' : 'data: [DONE]';
      assert.equal(text.split(terminal).length - 1, 1, `single SSE terminal: ${path}`);
      assert(!text.includes('event: error'), path);
      for (const streaming of [false, true]) {
        const before = providerCalls;
        const denied = await send({ ...requestBody, model: 'blocked', stream: streaming });
        assert.equal(denied.status, 403, `real authorization Policy denial: ${path}`);
        assert.equal(denied.headers.get('retry-after'), null);
        assert(denied.headers.get('content-type')?.includes('application/json'));
        observations.push({ path, method, status: denied.status, body: await denied.json() });
        assert.equal(providerCalls, before, 'denied request must not invoke provider');
      }
    }
    assert.equal(observations.filter((entry) => entry.status === 200).length, 5);
    // Explicit prefixes do not advertise endpoint-local routes at the Host root.
    for (const path of ['/v1/models', '/v1/messages', '/v1/responses', '/v1/chat/completions']) {
      const response = await fetch(`${origin}${path}`, { method: path.endsWith('/models') ? 'GET' : 'POST', signal: AbortSignal.timeout(5_000) });
      assert.equal(response.status, 404, `unmounted endpoint-local path ${path}`);
      await response.arrayBuffer();
    }
    assertDeploymentObservations(contract, observations);
    return observations;
  } finally {
    try { await socket?.stop(true); } finally {
      try { await host?.close(); } finally {
        try { await registry.close(); } finally { await rm(root, { recursive: true, force: true }); }
      }
    }
  }
}
