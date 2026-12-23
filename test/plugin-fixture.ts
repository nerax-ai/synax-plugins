import { afterEach } from 'bun:test';
import {
  EffectScope, runPluginFixtureHost,
  type DeclarativePlugin, type JsonObject,
} from '@nerax-ai/plugin';
import type { SynaxContributionHostContext, SynaxContributionMap, SynaxContributionLease } from '@synax-ai/sdk';

// One real owner per test, released even when an assertion fails.
let current: EffectScope | undefined;
export function testScope(): EffectScope {
  return current ??= new EffectScope('synax-plugin-test');
}
afterEach(async () => {
  const scope = current;
  current = undefined;
  await scope?.close();
});

export function contributionFactory<T extends keyof SynaxContributionMap>(plugin: DeclarativePlugin, type: T) {
  return async (options: Readonly<JsonObject>, host: SynaxContributionHostContext<SynaxContributionMap[T]>) => {
    const fixture = await testScope().acquire(
      () => runPluginFixtureHost({ plugin }), (fixture) => fixture.close(),
    );
    const descriptor = fixture.contributions.find((entry) => entry.type === type && entry.executable);
    if (!descriptor) throw new Error(`Missing ${type} contribution`);
    const lease = await fixture.registry.resolveContribution(plugin.manifest.id, type, descriptor.id) as SynaxContributionLease<T>;
    return lease.invoke(options, host);
  };
}
