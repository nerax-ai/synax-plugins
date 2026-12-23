import { expect, test } from 'bun:test';
import { endpointSSE } from '../shared/endpoint-http';
import type { LanguageStreamPart } from '@synax-ai/sdk';

function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('stream stalled')), 200); })]).finally(() => clearTimeout(timer));
}

test('an empty stream closes even when the protocol has no prefix or suffix', async () => {
  const response = await endpointSSE({ signal: new AbortController().signal, stream: async function* () {}, encode: () => '', error: () => 'error' });
  expect(await bounded(response.text())).toBe('');
});

test('Host revocation closes a backpressured iterator even if the consumer never reads', async () => {
  const controller = new AbortController();
  let closed!: () => void;
  const done = new Promise<void>((resolve) => { closed = resolve; });
  await endpointSSE({ signal: controller.signal, stream: async function* () {
    try { yield { type: 'text-delta', id: 't', delta: 'first' }; yield { type: 'text-delta', id: 't', delta: 'second' }; }
    finally { closed(); }
  }, encode: () => 'chunk', error: () => 'error' });
  await Promise.resolve();
  controller.abort();
  await bounded(done);
});

test('typed stream errors are not silently ignored, and success is withheld for a late failure', async () => {
  const finish: LanguageStreamPart = { type: 'finish', finishReason: 'stop', usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, reasoning: undefined } } };
  for (const late of [false, true]) {
    const response = await endpointSSE({ signal: new AbortController().signal, stream: async function* () {
      yield { type: 'text-delta', id: 't', delta: 'partial' };
      if (late) yield finish;
      yield { type: 'error', error: new Error('private-failure') };
    }, encode: (part) => part.type === 'finish' ? 'success' : 'partial', error: () => 'sanitized-error' });
    expect(await response.text()).toBe('partialsanitized-error');
  }
});

test('iterator.return has one owner across read completion, error and cancellation', async () => {
  for (const mode of ['complete', 'error', 'cancel'] as const) {
    let returns = 0;
    const source = (async function* (): AsyncGenerator<LanguageStreamPart, void, unknown> {
      yield { type: 'text-delta', id: 't', delta: 'partial' };
      if (mode === 'error') throw new Error('private');
      yield { type: 'text-delta', id: 't', delta: 'last' };
    })();
    const original = source.return.bind(source);
    source.return = (value) => { returns++; return original(value); };
    const response = await endpointSSE({ signal: new AbortController().signal, stream: () => source, encode: () => 'chunk', error: () => 'error' });
    if (mode === 'cancel') await response.body!.cancel();
    else await response.text();
    expect(returns).toBe(1);
  }
});
