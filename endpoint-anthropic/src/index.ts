import { definePlugin, type PluginManifest, type JsonObject } from '@nerax-ai/plugin';
import type { Endpoint, EndpointContext, EndpointRouter, SynaxContributionHostContext, SynaxPluginContext } from '@synax-ai/sdk';
import { endpointSSE, logEndpoint, retryAfterHeaders } from '../../shared/endpoint-http';
import manifest from '../manifest.json';
import { createInvocationOptions } from './context';
import { anthropicErrorBody, anthropicErrorStatus } from './errors';
import { decodeRequest, type AnthropicMessagesRequest } from './request';
import { encodeResponse } from './response';
import { StreamEncoder, errorEvent } from './streaming';

export function createAnthropicEndpoint(
  options: Readonly<JsonObject>,
  host: SynaxContributionHostContext<Endpoint>,
): Endpoint {
  assertEmptyOptions(options);
  return {
    basePath: '/',
    registerRoutes(app: EndpointRouter, ctx: EndpointContext) {
      app.post('/v1/messages', async (c) => {
        const startedAt = performance.now();
        try {
          const body = await c.req.json<AnthropicMessagesRequest>();
          const requestBytes = byteLength(body);
          const req = decodeRequest(body);
          const signal = AbortSignal.any([host.signal, c.req.raw.signal]);
          const invocation = createInvocationOptions(ctx, c, 'anthropic.messages', body);

          if (body.stream) {
            const encoder = new StreamEncoder();
            let messageStarted = false;
            return await endpointSSE({ signal,
              stream: (abortSignal) => ctx.language.stream({ ...req, abortSignal }, invocation),
              encode(part) {
                if (part.type === 'stream-start') return '';
                if (part.type === 'response-metadata') {
                  const line = encoder.encode(part);
                  if (line) messageStarted = true;
                  return line;
                }
                const prefix = messageStarted ? '' : encoder.start(`msg_${crypto.randomUUID().replace(/-/g, '')}`, req.model);
                messageStarted = true;
                return prefix + encoder.encode(part);
              },
              end: () => messageStarted ? encoder.end() : '',
              error: errorEvent,
              onError: (error) => ctx.logger.error(`endpoint=anthropic status=${anthropicErrorStatus(error)} stream=true durationMs=${elapsed(startedAt)}`),
            });
          }

          const res = await ctx.language.generate({ ...req, abortSignal: signal }, invocation);
          const encoded = encodeResponse(res);
          logEndpoint(() => ctx.logger.debug(`endpoint=anthropic status=200 stream=false requestBytes=${requestBytes} responseBytes=${byteLength(encoded)} durationMs=${elapsed(startedAt)}`));
          return c.json(encoded);
        } catch (error) {
          const status = anthropicErrorStatus(error);
          logEndpoint(() => ctx.logger.error(`endpoint=anthropic status=${status} durationMs=${elapsed(startedAt)}`));
          return c.json(anthropicErrorBody(error), status, retryAfterHeaders(error));
        }
      });

      app.get('/v1/models', (c) => c.json({
        data: ctx.models().map((model) => ({ id: model.id, display_name: model.id, created_at: new Date(0).toISOString() })),
      }));
    },
  };
}

export function setup(ctx: SynaxPluginContext): void {
  ctx.bind({ type: 'endpoint', id: 'anthropic', factory: createAnthropicEndpoint });
}

export default definePlugin({ manifest: manifest as PluginManifest, setup });

function assertEmptyOptions(options: Readonly<JsonObject>): void {
  if (Object.keys(options).length > 0) throw new Error('Anthropic Endpoint options are Host-owned; configure basePath in Synax');
}

function byteLength(value: unknown): number {
  try { return new TextEncoder().encode(JSON.stringify(value)).byteLength; } catch { return 0; }
}

function elapsed(startedAt: number): number {
  return Math.max(0, Math.round(performance.now() - startedAt));
}
