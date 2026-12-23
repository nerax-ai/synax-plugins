import { describe, expect, test } from 'bun:test';
import { createInvocationOptions } from '../src/context';

describe('Anthropic endpoint invocation context', () => {
  test('builds GatewayInvocationOptions from the HTTP request', () => {
    const caller = { source: 'server_authenticated' as const, id: 'caller-2' };
    const ctx = {
      caller: () => caller,
    };
    const body = { model: 'claude-sonnet-4-6', messages: [] };
    const c = {
      req: {
        raw: {
          headers: new Headers({ authorization: 'Bearer test', 'x-request-id': 'req-2' }),
        },
      },
    };

    const options = createInvocationOptions(ctx as any, c, 'anthropic.messages', body);

    expect(options).toEqual({
      endpointProtocol: 'anthropic.messages',
      caller,
      headers: {
        authorization: 'Bearer test',
        'x-request-id': 'req-2',
      },
      rawBody: body,
    });
  });
});
