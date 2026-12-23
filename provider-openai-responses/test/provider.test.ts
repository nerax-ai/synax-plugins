import { describe, expect, test } from 'bun:test';
import { OpenAIResponsesProvider } from '../src/provider';
import type { ProviderTransport } from '../../shared/provider-transport';

describe('OpenAI Responses provider metadata', () => {
  test('declares OpenAI Responses protocol support', () => {
    const provider = new OpenAIResponsesProvider(
      'openai-responses',
      { apiKey: 'test', baseURL: 'https://api.openai.com/v1' },
      {} as ProviderTransport,
    );

    expect(provider.protocols?.protocols).toEqual([{ id: 'openai.responses', capability: 'language' }]);
    expect(provider.protocols?.declaration?.pluginId).toBe('@synax-ai/provider-openai-responses');
    expect('models' in provider).toBe(false);
  });
});
