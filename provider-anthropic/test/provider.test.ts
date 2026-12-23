import { describe, expect, test } from 'bun:test';
import { AnthropicProvider } from '../src/provider';
import { parseProviderOptions } from '../src/options';
import type { ProviderTransport } from '../../shared/provider-transport';
import { decodeResponse } from '../src/response';
import { StreamDecoder } from '../src/streaming';

describe('Anthropic provider metadata', () => {
  test('declares Anthropic Messages protocol support', () => {
    const provider = new AnthropicProvider(
      'anthropic',
      { apiKey: 'test', baseURL: 'https://api.anthropic.com' },
      {} as ProviderTransport,
    );

    expect(provider.protocols?.protocols).toEqual([{ id: 'anthropic.messages', capability: 'language' }]);
    expect(provider.protocols?.declaration?.pluginId).toBe('@synax-ai/provider-anthropic');
    expect('models' in provider).toBe(false);
  });

  test('preserves non-standard Anthropic usage fields in provider metadata', () => {
    const decoded = decodeResponse({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-test',
      content: [{ type: 'text', text: 'hello' }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: {
        input_tokens: 10,
        output_tokens: 4,
        cache_read_input_tokens: 2,
        cache_creation_input_tokens: 1,
        server_tool_use: { web_search_requests: 0 },
        service_tier: 'standard',
      },
    });

    expect(decoded.usage).toEqual({
      inputTokens: {
        total: 10,
        noCache: undefined,
        cacheRead: 2,
        cacheWrite: 1,
      },
      outputTokens: {
        total: 4,
        reasoning: undefined,
      },
    });
    expect(decoded.providerMetadata).toEqual({
      stop_sequence: null,
      anthropic: {
        usage: {
          server_tool_use: { web_search_requests: 0 },
          service_tier: 'standard',
        },
      },
    });
  });

  test('preserves streaming Anthropic usage fields on finish parts', () => {
    const decoder = new StreamDecoder();
    const parts = [...decoder.handle({
      type: 'message_delta',
      delta: {
        stop_reason: 'tool_use',
        stop_sequence: null,
      },
      usage: {
        input_tokens: 196,
        output_tokens: 14,
        cache_read_input_tokens: 0,
        server_tool_use: { web_search_requests: 0 },
        service_tier: 'standard',
      },
    })];

    expect(parts[0]).toEqual({ type: 'stream-start' });
    expect(parts[1]).toEqual({
      type: 'finish',
      finishReason: 'tool-calls',
      usage: {
        inputTokens: {
          total: 196,
          noCache: undefined,
          cacheRead: 0,
          cacheWrite: undefined,
        },
        outputTokens: {
          total: 14,
          reasoning: undefined,
        },
      },
      providerMetadata: {
        stop_sequence: null,
        anthropic: {
          usage: {
            server_tool_use: { web_search_requests: 0 },
            service_tier: 'standard',
          },
        },
      },
    });
  });

  test('uses a buffered Messages response when native streaming is disabled', async () => {
    let streamed = false;
    let requestBody: Record<string, unknown> | undefined;
    const transport = {
      async requestText(_path: string, body: unknown) {
        requestBody = body as Record<string, unknown>;
        return JSON.stringify({
          id: 'msg_buffered',
          type: 'message',
          role: 'assistant',
          model: 'glm-buffered',
          content: [{ type: 'text', text: 'pong' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 4, output_tokens: 2 },
        });
      },
      async *streamLines() {
        streamed = true;
        throw new Error('native stream must not be opened');
      },
    } as unknown as ProviderTransport;
    const provider = new AnthropicProvider(
      'anthropic',
      { apiKey: 'test', baseURL: 'https://api.anthropic.com', streaming: false } as any,
      transport,
    );

    const parts = [];
    for await (const part of provider.language.stream({
      model: 'glm-buffered',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }],
    })) parts.push(part);

    expect(streamed).toBe(false);
    expect(requestBody).toMatchObject({ stream: false, model: 'glm-buffered' });
    expect(parts).toContainEqual({ type: 'text-delta', id: 'text-0', delta: 'pong' });
    expect(parts).toContainEqual(expect.objectContaining({
      type: 'finish',
      finishReason: 'stop',
      usage: { inputTokens: { total: 4 }, outputTokens: { total: 2 } },
    }));
  });

  test('validates and defaults the native streaming option', () => {
    expect(parseProviderOptions({ apiKey: 'test', baseURL: 'https://api.anthropic.com' })).toMatchObject({
      streaming: true,
    });
    expect(parseProviderOptions({ apiKey: 'test', baseURL: 'https://api.anthropic.com', streaming: false })).toMatchObject({
      streaming: false,
    });
    expect(() => parseProviderOptions({
      apiKey: 'test',
      baseURL: 'https://api.anthropic.com',
      streaming: 'sometimes',
    })).toThrow('Provider streaming option must be a boolean');
  });
});
