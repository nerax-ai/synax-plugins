import type { Endpoint, EndpointContext, EndpointRouter } from '@synax-ai/sdk';
import { endpointSSE, logEndpoint, retryAfterHeaders } from '../../../shared/endpoint-http';
import { createInvocationOptions } from '../context';
import { errorStatus, openAIErrorBody } from '../errors';
import { decodeRequest, type OpenAIResponsesRequest } from './request';
import { encodeResponse } from './response';
import { StreamEncoder, responseFailedEvent, sseEvent } from './streaming';

export function createResponsesEndpoint(hostSignal: AbortSignal): Endpoint {
  return {
    basePath: '/',
    registerRoutes(app: EndpointRouter, ctx: EndpointContext) {
      app.post('/v1/responses', async (c) => {
        const startedAt = performance.now();
        try {
          const body = await c.req.json<OpenAIResponsesRequest>();
          const req = decodeRequest(body);
          const invocation = createInvocationOptions(ctx, c, 'openai.responses', body);
          const signal = AbortSignal.any([hostSignal, c.req.raw.signal]);
          if (body.stream) {
            const id = `resp_${Math.random().toString(36).slice(2)}`;
            const encoder = new StreamEncoder();
            return await endpointSSE({ signal,
              stream: (abortSignal) => ctx.language.stream({ ...req, abortSignal }, invocation),
              encode: (part) => encoder.encode(part, req.model, id),
              prefix: sseEvent('response.created', { response: { id, object: 'response', created_at: Math.floor(Date.now() / 1000), model: req.model, status: 'in_progress' } }),
              error: (error) => responseFailedEvent(id, req.model, { code: String(errorStatus(error)), message: 'Upstream request failed' }),
              onError: (error) => ctx.logger.error(`endpoint=openai-responses status=${errorStatus(error)} stream=true durationMs=${Math.round(performance.now() - startedAt)}`),
            });
          }
          const res = await ctx.language.generate({ ...req, abortSignal: signal }, invocation);
          logEndpoint(() => ctx.logger.debug(`endpoint=openai-responses status=200 stream=false durationMs=${Math.round(performance.now() - startedAt)}`));
          return c.json(encodeResponse(res, res.usage?.inputTokens.total ?? 0));
        } catch (error) {
          const status = errorStatus(error);
          logEndpoint(() => ctx.logger.error(`endpoint=openai-responses status=${status} durationMs=${Math.round(performance.now() - startedAt)}`));
          return c.json(openAIErrorBody(error), status, retryAfterHeaders(error));
        }
      });
    },
  };
}
