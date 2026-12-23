import { describe, expect, test } from 'bun:test';
import { encodeResponse } from '../src/chat/response';
import { encodeStreamPart } from '../src/chat/streaming';

describe('OpenAI chat response encoding', () => {
  test('maps tool-call finish reason to OpenAI format', () => {
    const encoded = encodeResponse({
      id: 'msg-1',
      created: 123,
      model: 'test-model',
      choices: [{
        index: 0,
        finishReason: 'tool-calls',
        message: {
          role: 'assistant',
          content: [{
            type: 'tool-call',
            toolCallId: 'call-1',
            toolName: 'get_weather',
            input: { location: 'San Francisco' },
          }],
        },
      }],
      usage: {
        inputTokens: { total: 10 },
        outputTokens: { total: 3 },
      },
    } as any);

    expect(encoded.choices[0].finish_reason).toBe('tool_calls');
    expect(encoded.choices[0].message.tool_calls?.[0]).toEqual({
      id: 'call-1',
      type: 'function',
      function: {
        name: 'get_weather',
        arguments: '{"location":"San Francisco"}',
      },
    });
  });

  test('maps streaming tool-call finish reason to OpenAI format', () => {
    const chunk = encodeStreamPart({ type: 'finish', finishReason: 'tool-calls' } as any, 'test-model', 'chatcmpl-1');
    const data = JSON.parse(chunk!.split('\n')[0]!.slice('data: '.length));

    expect(data.choices[0].finish_reason).toBe('tool_calls');
  });
});
