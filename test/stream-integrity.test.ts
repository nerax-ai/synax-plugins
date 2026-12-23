import { expect, test } from 'bun:test';
import { StreamDecoder as Chat } from '../provider-openai-chat/src/streaming';
import { StreamDecoder as Responses } from '../provider-openai-responses/src/streaming';
import { encodeRequest as responses } from '../provider-openai-responses/src/request';
import { encodeRequest as anthropic } from '../provider-anthropic/src/request';
import { streamRequest as streamResponses } from '../provider-openai-responses/src/client';
import { streamRequest as streamAnthropic } from '../provider-anthropic/src/client';

const choice = { choices: [{ delta: {}, finish_reason: 'stop' }] };
const usage = { prompt_tokens: 10, completion_tokens: 5 };
test('Chat waits for a usage-only tail and never fabricates zero totals', () => {
  for (const split of [true, false]) {
    const decoder = new Chat();
    const parts = [...decoder.decode(JSON.stringify(split ? choice : { ...choice, usage }))];
    if (split) parts.push(...decoder.decode(JSON.stringify({ choices: [], usage })));
    parts.push(...decoder.finish());
    expect(parts.filter(x => x.type === 'finish')).toMatchObject([{ finishReason: 'stop', usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } } }]);
  }
  const decoder = new Chat();
  Array.from(decoder.decode(JSON.stringify(choice)));
  expect(() => Array.from(decoder.decode(JSON.stringify(choice)))).toThrow();
  expect(Array.from(decoder.finish())[0]).toMatchObject({ usage: { inputTokens: { total: undefined } } });
  expect(() => Array.from(new Chat().decode('{'))).toThrow();
  expect(() => Array.from(new Chat().finish())).toThrow();
});

test('Responses and Anthropic pass through the requested schema', () => {
  const schema = { type: 'object' as const, properties: {} };
  const input = { model: 'm', messages: [], responseFormat: { type: 'json-schema' as const, schema, name: 'result', strict: true } };
  expect(responses(input).text?.format).toEqual({ type: 'json_schema', name: 'result', strict: true, schema });
  expect(anthropic(input).output_config?.format).toEqual({ type: 'json_schema', schema });
});

test('Responses summaries are emitted once, never from encrypted content', () => {
  const d = new Responses();
  const parts = [...d.handle('response.reasoning_summary_text.delta', { item_id: 'a', delta: 'summary' }),
    ...d.handle('response.output_item.done', { item: { type: 'reasoning', id: 'a', summary: [{ text: 'summary' }] } }),
    ...d.handle('response.output_item.done', { item: { type: 'reasoning', id: 'b', encrypted_content: 'private' } }),
    ...d.handle('response.completed', { response: { status: 'completed' } })];
  expect(parts.filter(x => x.type === 'reasoning-delta')).toEqual([{ type: 'reasoning-delta', id: 'a', delta: 'summary' }]);
  expect(parts.at(-1)).toMatchObject({ finishReason: 'stop' });
});

test('damaged and error SSE records are terminal', async () => {
  for (const stream of [streamResponses, streamAnthropic]) {
    for (const line of ['data:{', 'data: {"type":"error"}']) {
      const transport = { async *streamLines() { yield line; } };
      await expect(stream({ transport, headers: {} } as unknown as Parameters<typeof stream>[0], '/', {}).next()).rejects.toThrow();
    }
  }
});

test('Chat accepts repeated identical accounting but rejects conflicting totals and truncated tools', () => {
  const decoder = new Chat();
  Array.from(decoder.decode(JSON.stringify({ ...choice, usage })));
  Array.from(decoder.decode(JSON.stringify({ choices: [], usage })));
  expect(() => Array.from(decoder.decode(JSON.stringify({ choices: [], usage: { ...usage, prompt_tokens: 1 } })))).toThrow();
  const tools = [{ id: 't', index: 0, function: { name: 'test', arguments: '{' } }];
  expect(() => Array.from(new Chat().decode(JSON.stringify({ choices: [{ delta: { tool_calls: tools }, finish_reason: 'length' }] })))).toThrow();
});
