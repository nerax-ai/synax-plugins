import { beforeAll, expect, test } from 'bun:test';
import Ajv2020 from 'ajv/dist/2020';
import * as generator from '../scripts/openapi-extensions';
import { endpointDeployment } from '../scripts/endpoint-deployment';

let local: Awaited<ReturnType<typeof generator.generateContracts>>;
beforeAll(async () => { local = await generator.generateContracts(); });

test('one deployment contract contains all five actual mounted operations and isolated schemas', async () => {
  const contract = await generator.generateDeploymentContract(endpointDeployment, local);
  expect(Object.entries(contract.paths).flatMap(([path, methods]) => Object.keys(methods).map((method) => `${method} ${path}`)).sort()).toEqual([
    'get /anthropic/v1/models', 'get /openai/v1/models',
    'post /anthropic/v1/messages', 'post /openai/v1/chat/completions', 'post /openai/v1/responses',
  ]);
  expect(Object.keys(contract.components.schemas)).toHaveLength(Object.keys(local.openai.components.schemas).length + Object.keys(local.anthropic.components.schemas).length);
  const ajv = new Ajv2020({ strict: false });
  const openai = ajv.compile({ ...contract.paths['/openai/v1/models']!.get!.responses['200']!.content['application/json']!.schema, components: contract.components });
  const anthropic = ajv.compile({ ...contract.paths['/anthropic/v1/models']!.get!.responses['200']!.content['application/json']!.schema, components: contract.components });
  const openaiBody = { object: 'list', data: [{ id: 'fixture', object: 'model', created: 0, owned_by: 'synax' }] };
  const anthropicBody = { data: [{ id: 'fixture', display_name: 'fixture', created_at: new Date(0).toISOString() }] };
  expect(openai(openaiBody)).toBe(true);
  expect(anthropic(anthropicBody)).toBe(true);
  expect(openai(anthropicBody)).toBe(false);
  expect(anthropic(openaiBody)).toBe(false);
  expect(contract['x-provenance'].deployment.config).toEqual(endpointDeployment);
  expect(contract['x-provenance'].deployment.configSha256).toMatch(/^[a-f0-9]{64}$/);
  expect(contract['x-provenance'].host.version).toBe('0.2.0');
  expect(contract['x-provenance'].host.sources['packages/server/src/server.ts']).toMatch(/^[a-f0-9]{64}$/);
});

test('deployment composition rejects duplicate mounts and unknown endpoints, not silent overwrites', async () => {
  await expect(generator.generateDeploymentContract({ endpoints: endpointDeployment.endpoints.map((entry) => ({ ...entry, basePath: '/same' })) }, local)).rejects.toThrow(/duplicate|collision/i);
  await expect(generator.generateDeploymentContract({ endpoints: endpointDeployment.endpoints.map((entry, index) => ({ ...entry, basePath: index ? '/same/nested' : '/same' })) }, local)).rejects.toThrow(/collision/i);
  await expect(generator.generateDeploymentContract({ endpoints: [{ use: 'unknown/endpoint', basePath: '/unknown' }] }, local)).rejects.toThrow(/unknown/i);
});

test('deployment composition rejects dangling schema references', async () => {
  const invalid = structuredClone(local);
  invalid.openai.components.schemas.Broken = { $ref: '#/components/schemas/Missing' };
  await expect(generator.generateDeploymentContract(endpointDeployment, invalid)).rejects.toThrow(/unresolved contract reference/i);
});

test('deployment paths follow supplied config rather than hardcoded product prefixes', async () => {
  const contract = await generator.generateDeploymentContract({ endpoints: endpointDeployment.endpoints.map((entry) => ({ ...entry, basePath: `/alternate${entry.basePath}` })) }, local);
  expect(Object.keys(contract.paths).every((path) => path.startsWith('/alternate/'))).toBe(true);
  // Do not pretend the Host normalized configurations which have not been verified.
  await expect(generator.generateDeploymentContract({ endpoints: [{ ...endpointDeployment.endpoints[0]!, basePath: '/openai/' }] }, local)).rejects.toThrow(/prefix|basePath/i);
});
