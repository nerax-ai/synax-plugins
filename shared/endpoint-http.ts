import { GatewayRejectionError, gatewayRejectionStatusCode, type LanguageStreamPart } from '@synax-ai/sdk';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

export function httpErrorStatus(error: unknown): ContentfulStatusCode {
  if (error instanceof GatewayRejectionError) return gatewayRejectionStatusCode(error.rejection.kind) as ContentfulStatusCode;
  try {
    const candidate = error as { statusCode?: unknown; status?: unknown } | null | undefined;
    const value = candidate?.statusCode ?? candidate?.status;
    const status = typeof value === 'number' || typeof value === 'string' ? Number(value) : 500;
    return (Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500) as ContentfulStatusCode;
  } catch { return 500; }
}

/** Retry metadata is a Policy contract, not an arbitrary upstream error property. */
export function retryAfterHeaders(error: unknown): Record<string, string> {
  if (!(error instanceof GatewayRejectionError)) return {};
  const status = gatewayRejectionStatusCode(error.rejection.kind);
  const value = error.rejection.retryAfterMs;
  if ((status !== 429 && status !== 503) || typeof value !== 'number' || !Number.isFinite(value) || value < 0) return {};
  const seconds = Math.ceil(value / 1000);
  return Number.isSafeInteger(seconds) ? { 'Retry-After': String(seconds) } : {};
}

/** Diagnostic observers must not change the HTTP outcome or skip iterator cleanup. */
export function logEndpoint(write: () => void): void {
  try { write(); } catch { /* logging has no response authority */ }
}

/** One bounded pending chunk; the iterator remains the owner of Synax request/stream leases. */
export async function endpointSSE(options: {
  stream(signal: AbortSignal): AsyncGenerator<LanguageStreamPart, void, unknown>;
  signal: AbortSignal;
  encode(part: LanguageStreamPart): string | null;
  prefix?: string;
  end?: () => string;
  error(error: unknown): string;
  onError?(error: unknown): void;
}): Promise<Response> {
  const local = new AbortController();
  const signal = AbortSignal.any([options.signal, local.signal]);
  const iterator = options.stream(signal);
  let closing: Promise<void> | undefined;
  let removeAbortListener = () => {};
  const close = () => closing ??= Promise.resolve().then(async () => {
    try { await iterator.return(); } finally { removeAbortListener(); }
  });
  let finish: LanguageStreamPart | undefined;
  let ended = false;
  async function nextChunk(): Promise<string | undefined> {
    while (!ended) {
      signal.throwIfAborted();
      const next = await iterator.next();
      signal.throwIfAborted();
      if (next.done) {
        ended = true;
        await close();
        // Commit success after upstream cleanup, never alongside a late error terminal.
        return (finish ? options.encode(finish) ?? '' : '') + (options.end?.() ?? '');
      }
      if (next.value.type === 'error') throw next.value.error;
      if (finish) throw new Error('Unexpected stream data after finish');
      if (next.value.type === 'finish') { finish = next.value; continue; }
      const chunk = options.encode(next.value);
      if (chunk) return chunk;
    }
    return undefined;
  }

  let first: string | undefined;
  try { first = await nextChunk(); }
  catch (error) {
    try { await close(); } catch { /* retain the original pre-header error */ }
    throw error;
  }
  let cancelled = false;
  const enc = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      const onAbort = () => {
        cancelled = true;
        try { controller.close(); } catch { /* consumer may already have cancelled */ }
        void close().catch(() => {});
      };
      signal.addEventListener('abort', onAbort, { once: true });
      removeAbortListener = () => signal.removeEventListener('abort', onAbort);
      if (signal.aborted) onAbort();
      else if (ended) removeAbortListener();
    },
    async pull(controller) {
      try {
        const chunk = first !== undefined ? `${options.prefix ?? ''}${first}` : await nextChunk();
        first = undefined;
        if (cancelled) return;
        if (signal.aborted || chunk === undefined || (!chunk && ended)) {
          await close();
          controller.close();
        } else if (chunk) controller.enqueue(enc.encode(chunk));
      } catch (error) {
        if (!cancelled) {
          if (!signal.aborted) {
            logEndpoint(() => options.onError?.(error));
            controller.enqueue(enc.encode(options.error(error)));
          }
          controller.close();
        }
        try { await close(); } catch { /* already represented by the terminal frame */ }
      }
    },
    async cancel(reason) {
      cancelled = true;
      local.abort(reason);
      try { await close(); } catch { /* cancellation has no remaining response channel */ }
    },
  }), { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' } });
}
