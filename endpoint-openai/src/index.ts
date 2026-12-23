import { definePlugin, type PluginManifest, type JsonObject } from '@nerax-ai/plugin';
import type { Endpoint, EndpointContext, EndpointRouter, SynaxContributionHostContext, SynaxPluginContext } from '@synax-ai/sdk';
import manifest from '../manifest.json';
import { createChatCompletionsEndpoint } from './chat';
import { createResponsesEndpoint } from './responses';

export function createOpenAIEndpoint(
  options: Readonly<JsonObject>,
  host: SynaxContributionHostContext<Endpoint>,
): Endpoint {
  if (Object.keys(options).length > 0) throw new Error('OpenAI Endpoint options are Host-owned; configure basePath in Synax');
  const chatEndpoint = createChatCompletionsEndpoint(host.signal);
  const responsesEndpoint = createResponsesEndpoint(host.signal);
  return {
    basePath: '/',
    registerRoutes(app: EndpointRouter, ctx: EndpointContext) {
      chatEndpoint.registerRoutes(app, ctx);
      responsesEndpoint.registerRoutes(app, ctx);
      app.get('/v1/models', (c) => c.json({
        object: 'list',
        data: ctx.models().map((model) => ({
          id: model.id,
          object: 'model',
          created: 0,
          owned_by: model.ownedBy ?? 'synax',
        })),
      }));
    },
  };
}

export function setup(ctx: SynaxPluginContext): void {
  ctx.bind({ type: 'endpoint', id: 'openai', factory: createOpenAIEndpoint });
}

export default definePlugin({ manifest: manifest as PluginManifest, setup });
