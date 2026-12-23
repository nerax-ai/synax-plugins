import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import Ajv2020 from 'ajv/dist/2020';
import { Synax } from '@synax-ai/core';
import type { GatewayRejection, LanguageStreamPart, Logger } from '@synax-ai/sdk';
import { generateContracts, generateDeploymentContract } from '../scripts/openapi-extensions';
import { endpointDeployment } from '../scripts/endpoint-deployment';
import { createOpenAIEndpoint } from '../endpoint-openai/src';
import { createAnthropicEndpoint } from '../endpoint-anthropic/src';
import { testScope } from './plugin-fixture';

test('generated contracts match real registrations, DTOs, HTTP success/error/headers and model lists', async () => {
  const contracts = await generateContracts();
  const deployment = await generateDeploymentContract(endpointDeployment, contracts);
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  const requests: Record<string, object> = {
    '/v1/chat/completions': { model: 'fixture', messages: [{ role: 'user', content: 'hello' }] },
    '/v1/responses': { model: 'fixture', input: 'hello' },
    '/v1/messages': { model: 'fixture', messages: [{ role: 'user', content: 'hello' }] },
  };
  for (const [name, contract] of Object.entries(contracts)) {
    const prefix = endpointDeployment.endpoints.find((entry) => entry.use.endsWith(`/${name}`))!.basePath;
    const logger: Logger = { debug() {}, info() {}, warn() {}, error() {}, scope() { return this; }, withContext() { return this; } };
    let rejection: GatewayRejection | undefined;
    const synax = new Synax({ logger, providers: [{ id: 'mock', name: 'mock', language: {
      async generate(request) { return { id: 'reply', created: 0, model: request.model, choices: [{ index: 0, message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }, finishReason: 'stop' }] }; },
      async *stream(): AsyncGenerator<LanguageStreamPart, void, unknown> { yield { type: 'text-delta', id: 't', delta: 'ok' }; yield { type: 'finish', finishReason: 'stop', usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, reasoning: undefined } } }; },
      async models() { return []; },
    } }], groups: [{ id: 'fixture', members: [{ provider: 'mock', model: 'mock-model' }] }], policies: [() => rejection ? { rejection } : {}] });
    const scope = testScope().createChild(name);
    const host = { instanceId: name, logger, signal: scope.signal, abort: (reason?: unknown) => scope.abort(reason), dispose: (_value: unknown, reason?: unknown) => scope.close(reason), defer: scope.defer.bind(scope), acquire: scope.acquire.bind(scope) };
    const app = new Hono();
    const endpoint = name === 'openai' ? createOpenAIEndpoint({}, host) : createAnthropicEndpoint({}, host);
    endpoint.registerRoutes(app, { logger, language: synax.language, models: () => synax.listModels() });
    expect(app.routes.map((route) => `${route.method.toLowerCase()} ${route.path}`).sort())
      .toEqual(Object.entries(contract.paths).flatMap(([path, methods]) => Object.keys(methods).map((method) => `${method} ${path}`)).sort());
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch });
    try {
      for (const [path, methods] of Object.entries(contract.paths)) for (const method of Object.keys(methods)) {
        // External Policy injection belongs to Synax, not createServer options.
        // This separate local socket validates the SAME deployed operation DTOs/headers.
        const operation = deployment.paths[`${prefix}${path}`]![method]!;
        const requestBody = requests[path];
        if (requestBody) {
          const validate = ajv.compile({ ...operation.requestBody!.content['application/json']!.schema, components: deployment.components });
          expect(validate(requestBody), JSON.stringify(validate.errors)).toBe(true);
        }
        const schema = operation.responses['200']!.content['application/json']!.schema;
        const validateSuccess = ajv.compile({ ...schema, components: deployment.components });
        expect(validateSuccess({ invalid: 'not the endpoint DTO' })).toBe(false);
        const response = await fetch(`http://127.0.0.1:${server.port}${path}`, { method: method.toUpperCase(), ...(method === 'post' ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(requestBody) } : {}) });
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(validateSuccess(body), `${name} ${path}: ${JSON.stringify(validateSuccess.errors)}`).toBe(true);
        if (method === 'get') {
          expect(JSON.stringify(body)).toContain('fixture');
          continue;
        }
        const stream = await fetch(`http://127.0.0.1:${server.port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...requestBody, stream: true }) });
        expect(stream.status).toBe(200);
        expect(stream.headers.get('content-type')).toContain('text/event-stream');
        expect(operation.responses['200']!.content['text/event-stream']?.schema.type).toBe('string');
        expect(await stream.text()).toContain('ok');
        for (const kind of ['deny', 'throttle', 'quota_exceeded', 'capacity_exceeded'] as const) {
          rejection = { kind, reason: 'test policy', retryAfterMs: 1250 };
          const denied = await fetch(`http://127.0.0.1:${server.port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(requestBody) });
          const errorContract = operation.responses[String(denied.status)]!;
          expect(errorContract).toBeDefined();
          const validateError = ajv.compile({ ...errorContract.content['application/json']!.schema, components: deployment.components });
          expect(validateError(await denied.json()), JSON.stringify(validateError.errors)).toBe(true);
          if (denied.status === 429 || denied.status === 503) {
            expect(errorContract.headers?.['Retry-After']).toBeDefined();
            expect(denied.headers.get('retry-after')).toBe('2');
          } else expect(denied.headers.get('retry-after')).toBeNull();
        }
        rejection = undefined;
      }
      expect(contract['x-provenance'].synax).toMatch(/^[a-f0-9]{40}$/);
      expect(contract['x-provenance'].nerax).toMatch(/^[a-f0-9]{40}$/);
      expect(Object.keys(contract['x-provenance'].sources).length).toBeGreaterThan(3);
    } finally { await scope.close(); await synax.close(); await server.stop(true); }
  }
});
