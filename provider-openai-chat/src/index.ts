import { definePlugin, type PluginManifest, type JsonObject } from '@nerax-ai/plugin';
import type { Provider, SynaxContributionHostContext, SynaxPluginContext } from '@synax-ai/sdk';
import manifest from '../manifest.json';
import { OpenAIChatProvider } from './provider';
import { ProviderTransport } from '../../shared/provider-transport';
import { parseProviderOptions } from '../../shared/provider-options';

export async function createOpenAIChatProvider(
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
    'openai-chat-provider-transport',
  );
  return new OpenAIChatProvider(host.instanceId, config, transport);
}

export function setup(ctx: SynaxPluginContext): void {
  ctx.bind({ type: 'provider', id: 'openai-chat', factory: createOpenAIChatProvider });
}

export default definePlugin({ manifest: manifest as PluginManifest, setup });
export { OpenAIChatProvider, ProviderTransport };
export type { OpenAIProviderConfig } from './types';
