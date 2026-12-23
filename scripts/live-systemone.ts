import { runPluginFixtureHost } from '@nerax-ai/plugin';
import { Synax } from '@synax-ai/core';
import plugin from '../provider-systemone/src';

// Never use a configurable destination for a live credential check.
if (process.argv.includes('--allow-paid-jev')) {
  const model = process.env.JEV_MODEL?.trim();
  if (!model || !process.env.JEV_API_KEY?.trim()) throw new Error('Explicit JEV_MODEL and JEV_API_KEY required');
  const fixture = await runPluginFixtureHost({ plugin });
  const gateway = new Synax({
    registry: fixture.registry,
    providers: [],
    groups: [{ id: 'live', members: [{ provider: 'jev', model }] }],
  });
  try {
    await gateway.addProvider({
      id: 'jev',
      use: '@synax-ai/provider-systemone/systemone',
      options: {
        endpoint: 'https://api.typesafe.ai/v1/systemone',
        apiKey: { backend: 'env', name: 'JEV_API_KEY', revision: 'live' },
      },
    });
    const result = await gateway.decision.askBoolean({
      model: 'live',
      state: 'A green apple',
      instructions: 'Is this a fruit?',
    });
    if (result.status !== 'answered' || result.answers.answer.value !== true)
      throw new Error('Jev decision not accepted');
    console.log('Jev smoke passed');
  } finally {
    await gateway.close();
    await fixture.close();
  }
} else {
  console.log('Skipped: live Jev requires explicit paid-call consent.');
}
