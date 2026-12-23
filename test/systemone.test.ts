import { searchRequest } from './locales/zh-CN';
import { expect, test } from 'bun:test';
import { retainedPackages } from '../scripts/packages';
test('System One ships as one independent plugin', () => {
  expect([...retainedPackages]).toContain('provider-systemone');
});

import { runPluginFixtureHost } from '@nerax-ai/plugin';
import { Synax } from '@synax-ai/core';
import plugin from '../provider-systemone/src';
import { decode, encode } from '../provider-systemone/src/protocol';

const questions = {
  urgent: { type: 'boolean', instructions: 'Urgent?' },
  route: { type: 'choice', instructions: 'Who?', criteria: { ops: 'Ops', docs: 'Docs' } },
  level: { type: 'score', instructions: 'Level?', criteria: ['Low', 'Medium', 'High'] },
} as const;
const input = { model: 'gate', state: { message: searchRequest }, questions };
const answers = {
  level: {
    type: 'score',
    score: 1.9,
    confidence: 0.9,
    probabilities: { 0: 0, 1: 0.1, 2: 0.9 },
    legend: { 0: 'Low', 1: 'Medium', 2: 'High' },
  },
  urgent: { type: 'noul', noul: 0.01 },
  route: {
    type: 'choice',
    choice: 'docs',
    probabilities: { ops: 0.08, docs: 0.92 },
    confidence: 0.87,
    answer_confidence: 0.81,
  },
};
const response = { model: 'pinned', answers, usage: { input_tokens: 12, output_tokens: 3 } };
const use = '@synax-ai/provider-systemone/systemone';

test('external Laya / Jev / Decisions shapes: one POST, pinned alias and original confidence', async () => {
  const seen: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as any;
      if (
        req.method !== 'POST' ||
        req.headers.has('authorization') ||
        body.questions.urgent.type !== 'noul' ||
        body.questions.level.criteria[2] !== 'High' ||
        body.questions.route.criteria.docs !== 'Docs' ||
        body.model !== 'alias' ||
        body.state.message !== input.state.message
      )
        return new Response('', { status: 400 });
      seen.push(new URL(req.url).pathname);
      return Response.json(response);
    },
  });
  const fixture = await runPluginFixtureHost({ plugin });
  const s = new Synax({
    registry: fixture.registry,
    providers: [],
    allowLoopbackEgress: true,
    groups: [{ id: 'gate', members: [{ provider: 'judge', model: 'alias' }] }],
  });
  try {
    for (const path of ['/v1/systemone', '/api/v1/decisions']) {
      const opts = { endpoint: new URL(path, server.url).href, allowLoopbackHTTP: true, responseModel: 'pinned' };
      if (s.getProvider('judge')) await s.updateProvider({ id: 'judge', use, options: opts });
      else await s.addProvider({ id: 'judge', use, options: opts });
      const result = await s.decision.askBatch(input);
      expect(result).toMatchObject({
        status: 'answered',
        provider: 'judge',
        model: 'pinned',
        usage: { inputTokens: 12, outputTokens: 3 },
        answers: {
          urgent: { value: false },
          level: { value: 1.9 },
          route: { value: 'docs', confidence: 0.87, answerConfidence: 0.81 },
        },
      });
      if (result.status === 'answered') expect(result.answers.urgent.confidence).toBeUndefined();
    }
    expect(seen).toEqual(['/v1/systemone', '/api/v1/decisions']);
  } finally {
    await s.close();
    await fixture.close();
    server.stop(true);
  }
});

test('protocol rejects inconsistent, missing, extra, truncated and out-of-domain answers', () => {
  const read = (patch: object) => decode({ ...response, ...patch }, 'pinned', questions);
  for (const patch of [
    { model: 'surprise' },
    { usage: { truncated: true } },
    { answers: { ...answers, extra: {} } },
    { answers: { urgent: answers.urgent } },
    { answers: { ...answers, route: { ...answers.route, choice: 'admin' } } },
    { answers: { ...answers, route: { ...answers.route, probabilities: undefined } } },
    { answers: { ...answers, route: { ...answers.route, confidence: 2 } } },
    { answers: { ...answers, level: { ...answers.level, score: 0.1 } } },
    { answers: { ...answers, urgent: { type: 'noul', noul: -1 } } },
  ])
    expect(() => read(patch)).toThrow();
  expect(read({ answers: { ...answers, urgent: { ...answers.urgent, abstain: true } } })).toHaveProperty(
    'reason',
    'low_confidence',
  );
  expect(() => encode({ ...input, questions: {} })).toThrow();
  expect(() => encode({ ...input, questions: { x: { ...questions.level, criteria: [] } } })).toThrow();
});

test('no credentials on cleartext; authorized fallback only on temporary service errors', async () => {
  let status = 503,
    hits = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      if (new URL(req.url).pathname === '/second') {
        hits++;
        return Response.json(response);
      }
      if (status === 200) return new Response('x'.repeat(65537));
      return new Response('', { status, headers: { location: '/second' } });
    },
  });
  const fixture = await runPluginFixtureHost({ plugin });
  const s = new Synax({
    registry: fixture.registry,
    providers: [],
    allowLoopbackEgress: true,
    resolveSecret: () => 'synthetic-key',
    groups: [{ id: 'gate', members: ['first', 'second'].map((provider) => ({ provider, model: 'pinned' })) }],
  });
  try {
    const opts = { endpoint: new URL('/first', server.url).href, allowLoopbackHTTP: true };
    await expect(
      s.addProvider({
        id: 'secret',
        use,
        options: { ...opts, apiKey: { backend: 'env', name: 'FIXTURE', revision: '1' } },
      }),
    ).rejects.toThrow();
    await expect(s.addProvider({ id: 'http', use, options: { endpoint: opts.endpoint } })).rejects.toThrow();
    await s.addProvider({ id: 'first', use, options: opts });
    await s.addProvider({ id: 'second', use, options: { ...opts, endpoint: new URL('/second', server.url).href } });
    expect(await s.decision.askBatch(input)).toHaveProperty('status', 'unavailable');
    expect(hits).toBe(0);
    const q = { ...input, allowedFallbacks: ['second'] };
    expect(await s.decision.askBatch(q)).toHaveProperty('provider', 'second');
    for (status of [401, 302, 200])
      expect(await s.decision.askBatch(q)).toHaveProperty(
        'reason',
        status === 200 ? 'invalid_result' : 'provider_error',
      );
    expect(await s.decision.askBatch({ ...q, state: 'x'.repeat(65537) })).toHaveProperty('reason', 'invalid_result');
    expect(hits).toBe(1);
  } finally {
    await s.close();
    await fixture.close();
    server.stop(true);
  }
});

test('cancellation ends the pending POST without calling a second provider', async () => {
  const begun = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let posts = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch() {
      posts++;
      begun.resolve();
      await release.promise;
      return Response.json(response);
    },
  });
  const fixture = await runPluginFixtureHost({ plugin });
  const s = new Synax({
    registry: fixture.registry,
    providers: [],
    allowLoopbackEgress: true,
    groups: [{ id: 'gate', members: ['a', 'b'].map((provider) => ({ provider, model: 'pinned' })) }],
  });
  try {
    for (const id of ['a', 'b'])
      await s.addProvider({ id, use, options: { endpoint: server.url.href, allowLoopbackHTTP: true } });
    const controller = new AbortController();
    const pending = s.decision.askBatch({ ...input, allowedFallbacks: ['b'], signal: controller.signal });
    await begun.promise;
    controller.abort();
    expect(await pending).toHaveProperty('reason', 'cancelled');
    expect(posts).toBe(1);
  } finally {
    release.resolve();
    server.stop(true);
    await s.close();
    await fixture.close();
  }
});
