import type { OpenAIStreamChunk } from './types';
import { InvalidModelStream, parseFrame } from '../../shared/stream-integrity';
import type { ProviderTransport } from '../../shared/provider-transport';

export interface HttpClientConfig {
  transport: ProviderTransport;
  headers: Record<string, string>;
}

export function createHttpClient(config: HttpClientConfig) {
  return async <T = unknown>(path: string, body: unknown, signal?: AbortSignal): Promise<T> => {
    const responseText = await config.transport.requestText(path, body, config.headers, signal);
    if (responseText.startsWith('data:') || responseText.startsWith('event:')) return reconstructChat(responseText) as T;
    let data: T;
    try { data = JSON.parse(responseText) as T; }
    catch { throw new Error('Upstream returned invalid JSON'); }
    if (data && typeof data === 'object' && 'error' in data) throw new Error('Upstream returned an API error');
    return data;
  };
}

export async function* streamRequest(
  config: HttpClientConfig,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  for await (const line of config.transport.streamLines(path, body, config.headers, signal)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (payload === '[DONE]') return;
    yield payload;
  }
}

function reconstructChat(responseText: string): unknown {
  let content = '';
  const toolCalls = new Map<number, { id: string; type: 'function'; function: { name: string; arguments: string } }>();
  let finishReason: string | null = null;
  let responseId = 'chatcmpl-stream';
  let model = 'unknown';
  let created = 0;
  let usage: unknown;
  for (const line of responseText.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (payload === '[DONE]') break;
    const chunk = parseFrame(payload) as unknown as OpenAIStreamChunk;
    if (!Array.isArray(chunk.choices)) throw new InvalidModelStream('Missing chat choices');
    if (finishReason && chunk.choices?.length) throw new InvalidModelStream('Choice after finish');
    responseId = chunk.id ?? responseId;
    model = chunk.model ?? model;
    created = chunk.created ?? created;
    usage = chunk.usage ?? usage;
    const choice = chunk.choices?.[0];
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    if (choice?.delta?.content) content += choice.delta.content;
    for (const call of choice?.delta?.tool_calls ?? []) {
      const index = call.index ?? 0;
      const current = toolCalls.get(index) ?? { id: call.id ?? `call-${index}`, type: 'function' as const, function: { name: call.function?.name ?? '', arguments: '' } };
      if (call.id) current.id = call.id;
      if (call.function?.name) current.function.name = call.function.name;
      if (call.function?.arguments) current.function.arguments += call.function.arguments;
      toolCalls.set(index, current);
    }
  }
  if (!finishReason) throw new InvalidModelStream('Missing chat finish reason');
  return {
    id: responseId,
    object: 'chat.completion',
    created,
    model,
    choices: [{ index: 0, message: { role: 'assistant', content: content || null, tool_calls: toolCalls.size ? [...toolCalls.values()] : undefined }, finish_reason: finishReason }],
    usage,
  };
}
