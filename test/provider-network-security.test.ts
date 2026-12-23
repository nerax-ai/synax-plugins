import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Logger } from '@synax-ai/sdk';
import { connect as netConnect, createServer } from 'node:net';
import { ProviderTransport as AnthropicTransport } from '../provider-anthropic/src';
import { ProviderTransport as OpenAIChatTransport } from '../provider-openai-chat/src';
import { ProviderTransport as OpenAIResponsesTransport } from '../provider-openai-responses/src';

const transports = [AnthropicTransport, OpenAIChatTransport, OpenAIResponsesTransport] as const;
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

let fixture: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  fixture = Bun.serve({
    port: 0,
    fetch(request) {
      return new Response(request.headers.get('host'));
    },
  });
});

afterAll(async () => {
  await fixture.stop(true);
});

describe('Provider transport destination security', () => {
  for (const Transport of transports) {
    test(`${Transport.name} rejects DNS answers that cross into non-public address space`, async () => {
      const create = () =>
        Transport.create(
          {
            instanceId: 'network-test',
            baseURL: 'https://provider.example.test/v1',
            logger,
            signal: new AbortController().signal,
          },
          async () => [
            { address: '93.184.216.34', family: 4 as const },
            { address: '127.0.0.1', family: 4 as const },
          ],
        );

      await expect(create()).rejects.toThrow('non-public');
    });

    test(`${Transport.name} permits loopback fixtures only through an explicit loopback host and pins it once`, async () => {
      let resolutions = 0;
      const resolveLoopback = async () => {
        resolutions++;
        return [{ address: '127.0.0.1', family: 4 as const }];
      };
      const transport = await Transport.create(
        {
          instanceId: 'network-test',
          baseURL: `http://localhost:${fixture.port}/v1`,
          logger,
          signal: new AbortController().signal,
        },
        resolveLoopback,
      );

      expect(await transport.requestText('first', {}, {})).toBe(`localhost:${fixture.port}`);
      expect(await transport.requestText('second', {}, {})).toBe(`localhost:${fixture.port}`);
      expect(resolutions).toBe(1);
      await transport.close();
      await transport.close();
      await expect(transport.requestText('after-close', {}, {})).rejects.toThrow('closed');

      await expect(
        Transport.create(
          {
            instanceId: 'network-test',
            baseURL: `http://fixture.example.test:${fixture.port}/v1`,
            logger,
            signal: new AbortController().signal,
          },
          resolveLoopback,
        ),
      ).rejects.toThrow('HTTPS');
    });

    test(`${Transport.name} validates and pins proxy DNS independently from the target`, async () => {
      const seen: string[] = [];
      await expect(
        Transport.create(
          {
            instanceId: 'network-test',
            baseURL: 'https://api.example.com/v1',
            proxy: 'http://proxy.example.test:8080',
            logger,
            signal: new AbortController().signal,
          },
          async (hostname) => {
            seen.push(hostname);
            return [
              {
                address: hostname === 'proxy.example.test' ? '169.254.169.254' : '93.184.216.34',
                family: 4 as const,
              },
            ];
          },
        ),
      ).rejects.toThrow('proxy DNS resolved to a non-public address');
      expect(seen).toEqual(['api.example.com', 'proxy.example.test']);
    });

    test(`${Transport.name} delegates Clash fake-IP targets to an explicit loopback proxy by hostname`, async () => {
      const authorities: string[] = [];
      const proxy = createServer((client) => {
        client.once('data', (request) => {
          const line = request.toString('latin1').split('\r\n', 1)[0] ?? '';
          const match = /^CONNECT ([^ ]+) HTTP\/1\.1$/.exec(line);
          if (match) authorities.push(match[1]!);
          client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        });
      });
      await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
      const address = proxy.address();
      if (!address || typeof address === 'string') throw new Error('proxy fixture did not bind a TCP port');

      const transport = await Transport.create(
        {
          instanceId: 'network-test',
          baseURL: 'https://provider.example.test/v1',
          proxy: `http://localhost:${address.port}`,
          logger,
          signal: new AbortController().signal,
        },
        async (hostname) => [
          {
            address: hostname === 'provider.example.test' ? '198.18.0.45' : '127.0.0.1',
            family: 4 as const,
          },
        ],
      );

      try {
        await expect(transport.requestText('proxied', {}, {})).rejects.toThrow('fetch failed');
        expect(authorities).toEqual(['provider.example.test:443']);
      } finally {
        await transport.close();
        await new Promise<void>((resolve, reject) =>
          proxy.close((error) => (error ? reject(error) : resolve())),
        );
      }
    });

    test(`${Transport.name} sends a pinned target address through an owned proxy tunnel`, async () => {
      const authorities: string[] = [];
      const proxy = createServer((client) => {
        client.once('data', (request) => {
          const line = request.toString('latin1').split('\r\n', 1)[0] ?? '';
          const match = /^CONNECT ([^ ]+) HTTP\/1\.1$/.exec(line);
          if (!match) {
            client.destroy(new Error('missing CONNECT'));
            return;
          }
          authorities.push(match[1]!);
          const upstream = netConnect({ host: '127.0.0.1', port: fixture.port! }, () => {
            client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            client.pipe(upstream);
            upstream.pipe(client);
          });
          upstream.once('error', (error) => client.destroy(error));
        });
      });
      await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
      const address = proxy.address();
      if (!address || typeof address === 'string') throw new Error('proxy fixture did not bind a TCP port');
      let resolutions = 0;
      const transport = await Transport.create(
        {
          instanceId: 'network-test',
          baseURL: `http://localhost:${fixture.port}/v1`,
          proxy: `http://localhost:${address.port}`,
          logger,
          signal: new AbortController().signal,
        },
        async () => {
          resolutions++;
          return [{ address: '127.0.0.1', family: 4 as const }];
        },
      );

      try {
        expect(await transport.requestText('proxied', {}, {})).toBe(`localhost:${fixture.port}`);
        expect(authorities).toEqual([`127.0.0.1:${fixture.port}`]);
        expect(resolutions).toBe(2);
      } finally {
        await transport.close();
        await new Promise<void>((resolve, reject) =>
          proxy.close((error) => (error ? reject(error) : resolve())),
        );
      }
    });
  }
});

test('non-streaming reads finish for split gzip bodies and cancel while waiting for the next chunk', async () => {
  const chunk = Bun.gzipSync(JSON.stringify({ ok: true }));
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === '/redirect') return Response.redirect(new URL('/split', req.url), 307);
    return new Response(new ReadableStream({
      async start(controller) {
        controller.enqueue(chunk.slice(0, 8));
        if (path === '/slow') return;
        await Bun.sleep(15);
        controller.enqueue(chunk.slice(8));
        controller.close();
      },
    }), { headers: { 'Content-Encoding': 'gzip' } });
  } });
  const transport = await OpenAIChatTransport.create({
    instanceId: 'compressed', baseURL: server.url.href, logger, signal: new AbortController().signal,
  });
  try {
    expect(await transport.requestText('/split', {}, {})).toBe('{"ok":true}');
    await expect(transport.requestText('/redirect', {}, {})).rejects.toThrow('307');
    await expect(transport.requestText('/slow', {}, {}, AbortSignal.timeout(100))).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(await transport.requestText('/split', {}, {})).toBe('{"ok":true}');
  } finally {
    await server.stop(true);
    await transport.close();
  }
}, 2500);
