import { describe, expect, test } from 'bun:test';
import { decodeRequest } from '../src/responses/request';

describe('OpenAI responses request decoding', () => {
  test('keeps normalized tool schemas and maps wire tool choices into the SDK contract', () => {
    const request = decodeRequest({ model: 'default', input: 'hello', tools: [{ type: 'function', name: 'lookup', inputSchema: { type: 'object' }, parameters: { type: 'string' } }], tool_choice: { type: 'function', name: 'lookup' } });
    expect(request.tools?.[0]).toMatchObject({ inputSchema: { type: 'object' } });
    expect(request.toolChoice).toEqual({ type: 'function', function: { name: 'lookup' } });
  });
  test('preserves instructions as a normalized system message for non-OpenAI providers', () => {
    const request = decodeRequest({
      model: 'default',
      instructions: 'Answer like a careful assistant.',
      input: 'Say hello.',
    });

    expect(request.messages[0]).toEqual({
      role: 'system',
      content: [{ type: 'text', text: 'Answer like a careful assistant.' }],
    });
    expect(request.messages[1]).toEqual({
      role: 'user',
      content: [{ type: 'text', text: 'Say hello.' }],
    });
    expect((request as any).providerOptions?.openai?.instructions).toBe('Answer like a careful assistant.');
  });
});
