import { afterEach, describe, expect, test } from 'bun:test';
import type { Logger } from '@synax-ai/sdk';
import { createServer, type Server } from 'node:http';
import { ProviderTransport as AnthropicTransport } from '../provider-anthropic/src';
import { ProviderTransport as OpenAIChatTransport } from '../provider-openai-chat/src';
import { ProviderTransport as OpenAIResponsesTransport } from '../provider-openai-responses/src';

const transports = [
  ['Anthropic', AnthropicTransport],
  ['OpenAI Chat', OpenAIChatTransport],
  ['OpenAI Responses', OpenAIResponsesTransport],
] as const;
const logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  withContext() { return this; },
  scope() {
    return this;
  },
} as Logger;

const servers = new Set<Server>();

afterEach(async () => {
  await Promise.all([...servers].map((server) => new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  })));
  servers.clear();
});

describe('Provider streaming transport', () => {
  for (const [name, Transport] of transports) {
    test(`${name} yields the first SSE line before the upstream response completes`, async () => {
      let responseCompletedAt = 0;
      const server = createServer((_request, response) => {
        response.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        response.flushHeaders();
        response.write('event: content_block_delta\n');
        response.write('data: {"type":"content_block_delta"}\n\n');
        setTimeout(() => {
          response.end('event: message_stop\ndata: {"type":"message_stop"}\n\n');
          responseCompletedAt = performance.now();
        }, 250);
      });
      servers.add(server);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('stream fixture did not bind a TCP port');

      const transport = await Transport.create(
        {
          instanceId: 'stream-test',
          baseURL: `http://localhost:${address.port}`,
          logger,
          signal: new AbortController().signal,
        },
        async () => [{ address: '127.0.0.1', family: 4 as const }],
      );

      try {
        const iterator = transport.streamLines('/v1/messages', { stream: true }, {})[Symbol.asyncIterator]();
        const first = await iterator.next();
        const firstLineAt = performance.now();

        expect(first).toEqual({ done: false, value: 'event: content_block_delta' });
        expect(responseCompletedAt).toBe(0);
        expect(firstLineAt).toBeLessThan(responseCompletedAt || Number.POSITIVE_INFINITY);
        await iterator.return?.(undefined);
      } finally {
        await transport.close();
      }
    });
  }
});
