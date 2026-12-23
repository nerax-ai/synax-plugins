import { definePlugin, type PluginManifest, type JsonObject } from '@nerax-ai/plugin';
import type { Provider, SynaxContributionHostContext, SynaxPluginContext } from '@synax-ai/sdk';
import manifest from '../manifest.json';
import { AnthropicProvider } from './provider';
import { ProviderTransport } from '../../shared/provider-transport';
import { parseProviderOptions } from './options';

export async function createAnthropicProvider(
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
    'anthropic-provider-transport',
  );
  return new AnthropicProvider(host.instanceId, config, transport);
}

export function setup(ctx: SynaxPluginContext): void {
  ctx.bind({ type: 'provider', id: 'anthropic', factory: createAnthropicProvider });
}

export default definePlugin({ manifest: manifest as PluginManifest, setup });
export { AnthropicProvider, ProviderTransport };
export type { AnthropicProviderConfig } from './types';
