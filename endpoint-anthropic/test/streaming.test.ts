import { describe, expect, test } from 'bun:test';
import { encodeResponse } from '../src/response';
import { errorEvent, StreamEncoder } from '../src/streaming';

describe('Anthropic streaming encoding', () => {
  test('redacts ordinary stream errors in Anthropic SSE', () => {
    const event = errorEvent('Upstream failed');
    const [eventLine, dataLine] = event.trim().split('\n');
    const data = JSON.parse(dataLine!.slice('data: '.length));

    expect(eventLine).toBe('event: error');
    expect(data).toEqual({
      type: 'error',
      error: {
        type: 'api_error',
        message: 'Internal Server Error',
      },
    });
  });

  test('emits empty tool input on tool_use content block start', () => {
    const encoder = new StreamEncoder();
    const encoded = encoder.encode({
      type: 'tool-input-start',
      id: 'toolu_1',
      toolName: 'get_weather',
    });
    const [, dataLine] = encoded.trim().split('\n');
    const data = JSON.parse(dataLine!.slice('data: '.length));

    expect(data).toEqual({
      type: 'content_block_start',
      index: 0,
      content_block: {
        type: 'tool_use',
        id: 'toolu_1',
        name: 'get_weather',
        input: {},
      },
    });
  });

  test('emits complete Anthropic usage fields on message delta', () => {
    const encoder = new StreamEncoder();
    const encoded = encoder.encode({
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
    const [, dataLine] = encoded.trim().split('\n');
    const data = JSON.parse(dataLine!.slice('data: '.length));

    expect(data).toEqual({
      type: 'message_delta',
      delta: { stop_reason: 'tool_use', stop_sequence: null },
      usage: {
        input_tokens: 196,
        output_tokens: 14,
        cache_read_input_tokens: 0,
        server_tool_use: { web_search_requests: 0 },
        service_tier: 'standard',
      },
    });
  });
});

describe('Anthropic response encoding', () => {
  test('restores Anthropic usage extras from provider metadata', () => {
    const encoded = encodeResponse({
      id: 'msg_1',
      created: 0,
      model: 'claude-test',
      choices: [{
        index: 0,
        message: { role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
        finishReason: 'stop',
      }],
      usage: {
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

    expect(encoded.usage).toEqual({
      input_tokens: 10,
      output_tokens: 4,
      cache_read_input_tokens: 2,
      cache_creation_input_tokens: 1,
      server_tool_use: { web_search_requests: 0 },
      service_tier: 'standard',
    });
  });
});
