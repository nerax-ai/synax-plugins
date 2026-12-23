import { expect, test } from 'bun:test';
import { ProviderTransport as AnthropicTransport } from '../provider-anthropic/src';
import { ProviderTransport as ChatTransport } from '../provider-openai-chat/src';
import { ProviderTransport as ResponsesTransport } from '../provider-openai-responses/src';

test('all providers use one source transport implementation', () => {
  expect(AnthropicTransport).toBe(ChatTransport);
  expect(ResponsesTransport).toBe(ChatTransport);
});
