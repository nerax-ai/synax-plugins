import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFilesystemPluginRegistry, EffectScope, MemoryPluginSecretsBackend, ContributionLeaseRevokedError } from '@nerax-ai/plugin';
import type { Provider, SynaxContributionHostContext } from '@synax-ai/sdk';
import type { Endpoint } from '@synax-ai/sdk';
import { Synax } from '@synax-ai/core';
import { Hono } from 'hono';
import assert from 'node:assert/strict';
import { assertDeploymentObservations, verifyServerDeployment } from './verify-server-deployment';

const plugins: Array<{ name: string; id: string; type: string; contributionId: string }> =
  JSON.parse(readFileSync(join(import.meta.dir, 'plugins.json'), 'utf8'));
const logger = { debug() {}, info() {}, warn() {}, error() {}, withContext() { return this; }, scope() { return this; } };
const fixture = Bun.serve({
  port: 0,
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/v1/systemone') return Response.json({ model: 'fixture', answers: { answer: { type: 'noul', noul: 0.97 } } });
    if (path === '/v1/messages') return Response.json({
      id: 'msg_fixture', type: 'message', role: 'assistant', model: 'fixture',
      content: [{ type: 'text', text: 'packed-ok' }], stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    if (path === '/v1/chat/completions') return Response.json({
      id: 'chat_fixture', object: 'chat.completion', created: 0, model: 'fixture',
      choices: [{ index: 0, message: { role: 'assistant', content: 'packed-ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
    if (path === '/v1/responses') return Response.json({
      id: 'resp_fixture', object: 'response', created_at: 0, model: 'fixture', status: 'completed',
      output: [{ id: 'item_1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'packed-ok' }] }],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    });
    return new Response('unexpected path', { status: 404 });
  },
});

try {
  for (const plugin of plugins) {
    const imported = await import(plugin.name);
    if (typeof imported.default?.setup !== 'function') throw new Error(`Invalid plugin export: ${plugin.name}`);
    const runtimeDomainId = `packed:${plugin.id}:${crypto.randomUUID()}`;
    const registry = createFilesystemPluginRegistry({
      appName: `synax-packed-${crypto.randomUUID()}`,
      runtimeDomainId,
      secretsBackend: new MemoryPluginSecretsBackend(runtimeDomainId),
      installDependencies: false,
      permissionPolicy: () => true,
    });
    const scope = new EffectScope(plugin.id);
    const host: SynaxContributionHostContext<Provider> = {
      instanceId: plugin.id, logger, signal: scope.signal,
      abort: (reason) => scope.abort(reason),
      dispose: (_value, reason) => scope.close(reason),
      defer: (dispose, label) => scope.defer(dispose, label),
      acquire: (acquire, dispose, label) => scope.acquire(acquire, dispose, label),
    };
    try {
      await registry.start();
      const mutation = await registry.install(`file:${join(import.meta.dir, 'node_modules', ...plugin.name.split('/'))}`, { enabled: true });
      if (!mutation.accepted) throw new Error(`Packed install rejected: ${plugin.name}`);
      const result = await mutation.operation.wait();
      if (result.status !== 'succeeded') throw new Error(result.diagnostic?.message ?? 'Packed activation failed');
      const lease = await registry.resolveContribution(plugin.id, plugin.type, plugin.contributionId);
      if (lease.canonicalId !== `${plugin.id}/${plugin.contributionId}`) throw new Error('Canonical ID mismatch');
      if (plugin.id === '@synax-ai/provider-systemone') {
        const provider = await lease.invoke({ endpoint: `http://127.0.0.1:${fixture.port}/v1/systemone`, allowLoopbackHTTP: true }, host) as Provider;
        const input = { model: 'fixture', state: {}, questions: { answer: { type: 'boolean', instructions: 'Is ready?' } } } as const;
        const result = await provider.decision!.askBatch(input);
        assert(result.status === 'answered' && result.answers.answer.value === true);
        await scope.close();
        assert.equal((await provider.decision!.askBatch(input)).status, 'unavailable');
      } else if (plugin.type === 'provider') {
        const prefix = plugin.id.endsWith('provider-anthropic') ? '' : '/v1';
        const provider = await lease.invoke({ apiKey: 'fixture-key', baseURL: `http://127.0.0.1:${fixture.port}${prefix}` }, host) as Provider;
        const response = await provider.language!.generate({ model: 'fixture', messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }] });
        if (!JSON.stringify(response.choices).includes('packed-ok')) throw new Error(`Packed request failed: ${plugin.name}`);
        await scope.close();
        let rejected = false;
        try { await provider.language!.generate({ model: 'fixture', messages: [] }); }
        catch { rejected = true; }
        if (!rejected) throw new Error('Closed packed provider accepted work');
      } else {
        const synax = new Synax({ logger, providers: [{ id: 'mock', name: 'mock' }], groups: [{ id: 'fixture', members: [{ provider: 'mock', model: 'fixture' }] }], policies: [() => ({ rejection: { kind: 'throttle', reason: 'packed-policy', retryAfterMs: 1250 } })] });
        const endpoint = await lease.invoke({}, host) as Endpoint;
        const app = new Hono();
        endpoint.registerRoutes(app, { logger, language: synax.language, models: () => [] });
        const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch });
        try {
          const paths = plugin.id.endsWith('endpoint-anthropic') ? ['/v1/messages'] : ['/v1/chat/completions', '/v1/responses'];
          for (const path of paths) {
            const response = await fetch(`http://127.0.0.1:${server.port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'fixture', messages: [], input: 'hello' }) });
            if (response.status !== 429 || response.headers.get('retry-after') !== '2') throw new Error(`Packed HTTP contract failed: ${path} ${response.status}`);
            if (!(await response.text()).includes('packed-policy')) throw new Error('Packed rejection missing');
          }
        } finally { await server.stop(true); await synax.close(); }
      }
      const uninstall = await registry.uninstall(plugin.id);
      if (!uninstall.accepted || (await uninstall.operation.wait()).status !== 'succeeded') throw new Error(`Packed uninstall failed: ${plugin.id}`);
      let invalidated = false;
      try { await lease.invoke({}, host); } catch (error) { invalidated = error instanceof ContributionLeaseRevokedError; }
      if (!invalidated) throw new Error('Uninstalled contribution lease remained usable');
    } finally {
      try { await scope.close(); } finally { await registry.close(); }
    }
  }
  const endpoints = await Promise.all(plugins.filter((plugin) => plugin.type === 'endpoint').map(async (plugin) => (await import(plugin.name)).default));
  const contract = JSON.parse(readFileSync(join(import.meta.dir, 'openapi-deployment.json'), 'utf8'));
  const observations = await verifyServerDeployment(
    endpoints,
    JSON.parse(readFileSync(join(import.meta.dir, 'endpoint-deployment.json'), 'utf8')),
    contract,
  );
  // Use actual HTTP observations from installed packages, not hand-authored DTOs.
  // Each protocol must reject the OTHER protocol's successful model-list body.
  const models = observations.filter((entry) => entry.method === 'get');
  assert.equal(models.length, 2);
  for (const [index, model] of models.entries()) {
    assert.throws(() => assertDeploymentObservations(contract, [{ ...model, body: models[1 - index]!.body }]), /schema mismatch/);
  }
  console.log('packed public createServer: five operations, distinct models, SSE and authorization denial on one socket');
} finally {
  await fixture.stop(true);
}
console.log('packed activation and provider requests ok:', plugins.length);
