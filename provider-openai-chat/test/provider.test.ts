import { describe, expect, test } from 'bun:test';
import { OpenAIChatProvider } from '../src/provider';
import type { ProviderTransport } from '../../shared/provider-transport';

describe('OpenAI Chat provider metadata', () => {
  test('declares OpenAI Chat protocol support', () => {
    const provider = new OpenAIChatProvider(
      'openai-chat',
      { apiKey: 'test', baseURL: 'https://api.openai.com/v1' },
      {} as ProviderTransport,
    );

    expect(provider.protocols?.protocols).toEqual([{ id: 'openai.chat-completions', capability: 'language' }]);
    expect(provider.protocols?.declaration?.pluginId).toBe('@synax-ai/provider-openai-chat');
    expect('models' in provider).toBe(false);
  });
});
