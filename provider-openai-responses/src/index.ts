import { definePlugin, type PluginManifest, type JsonObject } from '@nerax-ai/plugin';
import type { Provider, SynaxContributionHostContext, SynaxPluginContext } from '@synax-ai/sdk';
import manifest from '../manifest.json';
import { OpenAIResponsesProvider } from './provider';
import { ProviderTransport } from '../../shared/provider-transport';
import { parseProviderOptions } from '../../shared/provider-options';

export async function createOpenAIResponsesProvider(
  options: Readonly<JsonObject>,
  host: SynaxContributionHostContext<Provider>,
): Promise<Provider> {
  const config = parseProviderOptions(options);
  const transport = await host.acquire(
    (signal) =>
      ProviderTransport.create({
        instanceId: host.instanceId,
        baseURL: config.baseURL,
        proxy: config.proxy,
        logger: host.logger,
        signal,
      }),
    (resource) => resource.close(),
    'openai-responses-provider-transport',
  );
  return new OpenAIResponsesProvider(host.instanceId, config, transport);
}

export function setup(ctx: SynaxPluginContext): void {
  ctx.bind({ type: 'provider', id: 'openai-responses', factory: createOpenAIResponsesProvider });
}

export default definePlugin({ manifest: manifest as PluginManifest, setup });
export { OpenAIResponsesProvider, ProviderTransport };
export type { OpenAIResponsesProviderConfig } from './types';
