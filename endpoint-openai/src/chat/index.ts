import type { Endpoint, EndpointContext, EndpointRouter } from '@synax-ai/sdk';
import { endpointSSE, logEndpoint, retryAfterHeaders } from '../../../shared/endpoint-http';
import { createInvocationOptions } from '../context';
import { errorStatus, openAIErrorBody, openAIErrorSSE } from '../errors';
import { decodeRequest, type OpenAIChatRequest } from './request';
import { encodeResponse } from './response';
import { encodeStreamPart } from './streaming';

export function createChatCompletionsEndpoint(hostSignal: AbortSignal): Endpoint {
  return {
    basePath: '/',
    registerRoutes(app: EndpointRouter, ctx: EndpointContext) {
      app.post('/v1/chat/completions', async (c) => {
        const startedAt = performance.now();
        try {
          const body = await c.req.json<OpenAIChatRequest>();
          const req = decodeRequest(body);
          const invocation = createInvocationOptions(ctx, c, 'openai.chat-completions', body);
          const signal = AbortSignal.any([hostSignal, c.req.raw.signal]);
          if (body.stream) {
            const id = `chatcmpl-${Math.random().toString(36).slice(2)}`;
            return await endpointSSE({ signal,
              stream: (abortSignal) => ctx.language.stream({ ...req, abortSignal }, invocation),
              encode: (part) => encodeStreamPart(part, req.model, id, body.stream_options?.include_usage === true),
              end: () => 'data: [DONE]\n\n',
              error: (error) => openAIErrorSSE(error) + 'data: [DONE]\n\n',
              onError: (error) => ctx.logger.error(`endpoint=openai-chat status=${errorStatus(error)} stream=true durationMs=${Math.round(performance.now() - startedAt)}`),
            });
          }
          const res = await ctx.language.generate({ ...req, abortSignal: signal }, invocation);
          logEndpoint(() => ctx.logger.debug(`endpoint=openai-chat status=200 stream=false durationMs=${Math.round(performance.now() - startedAt)}`));
          return c.json(encodeResponse(res));
        } catch (error) {
          const status = errorStatus(error);
          logEndpoint(() => ctx.logger.error(`endpoint=openai-chat status=${status} durationMs=${Math.round(performance.now() - startedAt)}`));
          return c.json(openAIErrorBody(error), status, retryAfterHeaders(error));
        }
      });
    },
  };
}
