import { brotliDecompress, unzip } from 'node:zlib';
import { promisify } from 'node:util';
import { request as undiciRequest } from 'undici/index.js';
import type { Logger } from '@synax-ai/sdk';
import {
  createPinnedTransportTarget,
  defaultHostResolver,
  type HostResolver,
  type PinnedTransportTarget,
} from './transport-security';

export interface ProviderTransportOptions {
  instanceId: string;
  baseURL: string;
  proxy?: string;
  logger: Logger;
  signal: AbortSignal;
}

interface StreamingBody extends AsyncIterable<Uint8Array> {
  destroy(error?: Error): void;
}

export class ProviderTransport {
  readonly #baseURL: URL;
  readonly #urlClass: string;
  readonly #logger: Logger;
  readonly #instanceId: string;
  readonly #controller = new AbortController();
  readonly #readers = new Set<StreamingBody>();
  readonly #dispatcher: PinnedTransportTarget['dispatcher'];
  readonly #detachParent: () => void;
  #closed = false;

  private constructor(options: ProviderTransportOptions, target: PinnedTransportTarget) {
    this.#baseURL = target.baseURL;
    this.#urlClass = target.urlClass;
    this.#logger = options.logger;
    this.#instanceId = options.instanceId;
    this.#dispatcher = target.dispatcher;
    const abort = () => this.#controller.abort(options.signal.reason);
    if (options.signal.aborted) abort();
    else options.signal.addEventListener('abort', abort, { once: true });
    this.#detachParent = () => options.signal.removeEventListener('abort', abort);
  }

  static async create(
    options: ProviderTransportOptions,
    resolveHost: HostResolver = defaultHostResolver,
  ): Promise<ProviderTransport> {
    if (options.signal.aborted) throw new DOMException('Provider transport is closed', 'AbortError');
    const target = await createPinnedTransportTarget(options.baseURL, options.proxy, resolveHost);
    return new ProviderTransport(options, target);
  }

  async getCatalog(path: string, headers: Readonly<Record<string, string>>, signal: AbortSignal): Promise<unknown> {
    this.#assertOpen();
    signal.throwIfAborted();
    const response = await undiciRequest(this.#url(path), {
      method: 'GET',
      headers,
      dispatcher: this.#dispatcher as any,
      signal: combineSignals(this.#controller.signal, signal) as any,
    });
    if (response.statusCode !== 200) {
      response.body.on('error', () => {}); // Undici emits abort when discarding a non-success body.
      response.body.destroy();
      throw new Error('Model discovery failed');
    }
    const decoder = new TextDecoder();
    let text = '',
      size = 0;
    try {
      for await (const value of response.body) {
        if ((size += value.byteLength) > 2_000_000) throw Error('Model response too large');
        text += decoder.decode(value, { stream: true });
      }
    } finally {
      response.body.destroy();
    }
    try {
      return JSON.parse(text + decoder.decode());
    } catch {
      throw Error('Invalid model list');
    }
  }

  async requestText(
    path: string,
    body: unknown,
    headers: Readonly<Record<string, string>>,
    signal?: AbortSignal,
  ): Promise<string> {
    this.#assertOpen();
    const startedAt = performance.now();
    const requestSignal = combineSignals(this.#controller.signal, signal);
    // Keep the pinned dispatcher but avoid fetch's WebStream bridge: on Bun a
    // split response can otherwise hang after headers, even after cancellation.
    const response = await undiciRequest(this.#url(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept-Encoding': 'identity', ...headers },
      body: JSON.stringify(body),
      dispatcher: this.#dispatcher as any,
      signal: requestSignal as any,
    }).catch((cause) => {
      requestSignal.throwIfAborted();
      throw new TypeError('fetch failed', { cause });
    });
    const { statusCode, body: stream } = response;
    // request() does not follow redirects; reject all non-success bodies.
    if (statusCode < 200 || statusCode >= 300) {
      stream.on('error', () => {});
      stream.destroy();
      this.#log(statusCode, performance.now() - startedAt, 0, false);
      throw new Error(`Upstream request failed with status ${statusCode}`);
    }
    const encoding = String(response.headers['content-encoding'] ?? 'identity').toLowerCase();
    const text = encoding === 'identity'
      ? await stream.text()
      : await decodeCompressed(encoding, await stream.arrayBuffer());
    this.#log(statusCode, performance.now() - startedAt, byteLength(text), false);
    return text;
  }

  async *streamLines(
    path: string,
    body: unknown,
    headers: Readonly<Record<string, string>>,
    signal?: AbortSignal,
  ): AsyncGenerator<string> {
    this.#assertOpen();
    const startedAt = performance.now();
    const response = await undiciRequest(this.#url(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...headers },
      body: JSON.stringify(body),
      dispatcher: this.#dispatcher as any,
      signal: combineSignals(this.#controller.signal, signal) as any,
    });
    if (response.statusCode < 200 || response.statusCode >= 300) {
      response.body.destroy();
      this.#log(response.statusCode, performance.now() - startedAt, 0, true);
      throw new Error(`Upstream request failed with status ${response.statusCode}`);
    }
    const responseBody = response.body as StreamingBody;
    this.#readers.add(responseBody);
    const decoder = new TextDecoder();
    let buffer = '';
    let bytes = 0;
    try {
      for await (const chunk of responseBody) {
        const value = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        bytes += value.byteLength;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) yield line;
      }
      buffer += decoder.decode();
      if (buffer) yield buffer;
      this.#log(response.statusCode, performance.now() - startedAt, bytes, true);
    } finally {
      this.#readers.delete(responseBody);
      responseBody.destroy();
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#detachParent();
    this.#controller.abort(new Error('Provider transport closed'));
    const readers = [...this.#readers];
    this.#readers.clear();
    for (const reader of readers) reader.destroy();
    await this.#dispatcher.close();
  }

  #url(path: string): URL {
    return new URL(path.replace(/^\/+/, ''), this.#baseURL);
  }

  #assertOpen(): void {
    if (this.#closed || this.#controller.signal.aborted) throw new DOMException('Provider transport is closed', 'AbortError');
  }

  #log(status: number, duration: number, responseBytes: number, stream: boolean): void {
    this.#logger.debug(
      `provider=${this.#instanceId} urlClass=${this.#urlClass} status=${status} stream=${stream} durationMs=${Math.max(0, Math.round(duration))} responseBytes=${responseBytes}`,
    );
  }
}

function combineSignals(owner: AbortSignal, request?: AbortSignal): AbortSignal {
  return request ? AbortSignal.any([owner, request]) : owner;
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

// Some upstreams still compress despite Accept-Encoding: identity.
async function decodeCompressed(encoding: string, bytes: ArrayBuffer): Promise<string> {
  const options = { maxOutputLength: 32 * 1024 * 1024 };
  if (encoding === 'gzip' || encoding === 'x-gzip' || encoding === 'deflate') {
    return (await promisify(unzip)(Buffer.from(bytes), options)).toString('utf8');
  }
  if (encoding === 'br') return (await promisify(brotliDecompress)(Buffer.from(bytes), options)).toString('utf8');
  throw new Error('Unsupported upstream content encoding');
}
