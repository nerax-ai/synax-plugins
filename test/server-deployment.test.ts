import { expect, test } from 'bun:test';
import openai from '../endpoint-openai/src';
import anthropic from '../endpoint-anthropic/src';
import { endpointDeployment } from '../scripts/endpoint-deployment';
import { generateContracts, generateDeploymentContract } from '../scripts/openapi-extensions';
import { assertDeploymentObservations, verifyServerDeployment } from '../scripts/verify-server-deployment';

test('public createServer serves five operations, separate models, SSE and authorization from one socket', async () => {
  const local = await generateContracts();
  for (const config of [endpointDeployment, { endpoints: endpointDeployment.endpoints.map((entry) => ({ ...entry, basePath: `/alternate${entry.basePath}` })) }]) {
    const contract = await generateDeploymentContract(config, local);
    const observations = await verifyServerDeployment([openai, anthropic], config, contract);
    const models = observations.filter((entry) => entry.method === 'get');
    expect(models).toHaveLength(2);
    for (const [index, model] of models.entries()) {
      expect(() => assertDeploymentObservations(contract, [{ ...model, body: models[1 - index]!.body }])).toThrow(/schema mismatch/);
    }
    expect(observations.filter((entry) => entry.status === 200)).toHaveLength(5);
    expect(observations.filter((entry) => entry.status === 403)).toHaveLength(6);
  }
}, 20_000);

test('packed deployment verifier rejects a real models response against the other protocol schema', async () => {
  const contract = await generateDeploymentContract();
  contract.paths['/openai/v1/models']!.get!.responses['200']!.content['application/json']!.schema =
    contract.paths['/anthropic/v1/models']!.get!.responses['200']!.content['application/json']!.schema;
  // Both actual bodies contain "fixture". The shared packed verifier itself must
  // reject the wrong protocol shape, without this test's separate Ajv loop.
  await expect(verifyServerDeployment([openai, anthropic], endpointDeployment, contract)).rejects.toThrow(/schema mismatch.*openai\/v1\/models/i);
}, 20_000);
