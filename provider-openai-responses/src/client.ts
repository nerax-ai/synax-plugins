import { streamEvents, parseFrame, InvalidModelStream } from '../../shared/stream-integrity';
import type { ProviderTransport } from '../../shared/provider-transport';

export interface HttpClientConfig {
  transport: ProviderTransport;
  headers: Record<string, string>;
}

export function createHttpClient(config: HttpClientConfig) {
  return async <T = unknown>(path: string, body: unknown, signal?: AbortSignal): Promise<T> => {
    const responseText = await config.transport.requestText(path, body, config.headers, signal);
    let data: T;
    try { data = JSON.parse(responseText) as T; }
    catch {
      const reconstructed = reconstructFromSSE(responseText);
      if (!reconstructed) throw new Error('Upstream returned invalid JSON');
      data = reconstructed as T;
    }
    if (data && typeof data === 'object' && 'error' in data && (data as any).error) throw new Error('Upstream returned an API error');
    return data;
  };
}

export async function* streamRequest(
  config: HttpClientConfig,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): AsyncGenerator<{ event: string; data: unknown }> {
  yield* streamEvents(config.transport.streamLines(path, body, config.headers, signal));
}

function reconstructFromSSE(sseText: string): unknown | null {
  const outputItems: any[] = [];
  const textBuffers = new Map<string, string>();
  const toolBuffers = new Map<string, string>();
  let completedResponse: any = null;
  for (const line of sseText.split('\n')) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (payload === '[DONE]') break;
    const event: any = parseFrame(payload);
    if (event.type === 'error' || event.type === 'response.failed') throw new InvalidModelStream('Response failed');
    if (event.type === 'response.output_item.added' && event.item) {
      outputItems.push(event.item.type === 'message' ? { ...event.item, content: [{ type: 'output_text', text: '' }] } : { ...event.item });
      if (event.item.type === 'function_call') toolBuffers.set(event.item.id, '');
    }
    if (event.type === 'response.output_text.delta') textBuffers.set(event.item_id, (textBuffers.get(event.item_id) ?? '') + event.delta);
    if (event.type === 'response.function_call_arguments.delta') toolBuffers.set(event.item_id, (toolBuffers.get(event.item_id) ?? '') + event.delta);
    if (event.type === 'response.output_item.done' && event.item) {
      const index = outputItems.findIndex((item: any) => item.id === event.item.id);
      if (index >= 0) outputItems[index] = event.item.type === 'message'
        ? { ...event.item, content: [{ type: 'output_text', text: textBuffers.get(event.item.id) ?? '' }] }
        : event.item.type === 'function_call'
          ? { ...event.item, arguments: toolBuffers.get(event.item.id) ?? event.item.arguments ?? '' }
          : event.item;
    }
    if ((event.type === 'response.completed' || event.type === 'response.incomplete') && event.response) completedResponse = event.response;
  }
  return completedResponse ? { ...completedResponse, output: completedResponse.output?.length ? completedResponse.output : outputItems } : null;
}
