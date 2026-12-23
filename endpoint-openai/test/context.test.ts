import { describe, expect, test } from 'bun:test';
import { createInvocationOptions } from '../src/context';

describe('OpenAI endpoint invocation context', () => {
  test('builds GatewayInvocationOptions from the HTTP request', () => {
    const caller = { source: 'host_asserted' as const, id: 'caller-1' };
    const ctx = {
      caller: () => caller,
    };
    const body = { model: 'gpt-4.1', messages: [] };
    const c = {
      req: {
        raw: {
          headers: new Headers({ authorization: 'Bearer test', 'x-request-id': 'req-1' }),
        },
      },
    };

    const options = createInvocationOptions(ctx as any, c, 'openai.chat-completions', body);

    expect(options).toEqual({
      endpointProtocol: 'openai.chat-completions',
      caller,
      headers: {
        authorization: 'Bearer test',
        'x-request-id': 'req-1',
      },
      rawBody: body,
    });
  });
});
