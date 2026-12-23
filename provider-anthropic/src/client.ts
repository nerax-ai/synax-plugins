import { streamEvents } from '../../shared/stream-integrity';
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
): AsyncGenerator<{ event: string; data: unknown }> {
  yield* streamEvents(config.transport.streamLines(path, body, config.headers, signal));
}
