import { definePlugin, type PluginManifest, type JsonObject } from '@nerax-ai/plugin';
import type { Provider, SynaxContributionHostContext, SynaxPluginContext } from '@synax-ai/sdk';
import { request } from 'undici/index.js';
import { createPinnedTransportTarget } from '../../shared/transport-security';
import manifest from '../manifest.json';
import { encode, decode } from './protocol';

const limit = 64 * 1024;
const bad = { status: 'unavailable', reason: 'invalid_result' } as const;

export async function createSystemOneProvider(
  options: Readonly<JsonObject>,
  host: SynaxContributionHostContext<Provider>,
): Promise<Provider> {
  const { endpoint, apiKey, responseModel } = options;
  if (typeof endpoint !== 'string' || !endpoint.trim()) throw new TypeError('Decision endpoint required');
  if (apiKey !== undefined && (typeof apiKey !== 'string' || !apiKey.trim() || /[\r\n]/.test(apiKey))) {
    throw new TypeError('Invalid decision credential');
  }
  if (responseModel !== undefined && (typeof responseModel !== 'string' || !responseModel.trim())) {
    throw new TypeError('Invalid response model');
  }
  if (options.proxy !== undefined) throw new TypeError('Decision proxy is not supported');
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new TypeError('Invalid decision endpoint');
  }
  if (url.protocol !== 'https:' && !(options.allowLoopbackHTTP === true && !apiKey && url.protocol === 'http:')) {
    throw new TypeError('Decision endpoint requires HTTPS');
  }
  // Keep the exact path; the shared transport validates the origin and pins DNS.
  const target = await host.acquire(
    () => createPinnedTransportTarget(endpoint, undefined),
    (resource) => resource.dispatcher.close(),
    'systemone-transport',
  );
  return {
    id: host.instanceId,
    name: 'System One',
    decision: {
      async askBatch(input) {
        const signal = AbortSignal.any([host.signal, input.signal ?? AbortSignal.timeout(2500)]);
        if (signal.aborted) return { status: 'unavailable', reason: 'cancelled' };
        let body: string;
        let questions;
        try {
          questions = structuredClone(input.questions);
          body = encode({ ...input, questions });
          if (new TextEncoder().encode(body).length > limit || (apiKey && body.includes(apiKey))) return bad;
        } catch {
          return bad;
        }
        try {
          // One POST, no redirect handling or decompression. Bound both declared and chunked replies.
          const response = await request(url, {
            method: 'POST',
            body,
            signal,
            dispatcher: target.dispatcher as import('undici').Dispatcher,
            headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: 'Bearer ' + apiKey } : {}) },
          });
          try {
            const status = response.statusCode;
            if (status < 200 || status >= 300) {
              return {
                status: 'unavailable',
                reason: [429, 502, 503, 504].includes(status) ? 'service_unavailable' : 'provider_error',
              };
            }
            if (Number(response.headers['content-length']) > limit) return bad;
            const decoder = new TextDecoder('utf-8', { fatal: true });
            let bytes = 0,
              content = '';
            for await (const chunk of response.body) {
              bytes += chunk.byteLength;
              if (bytes > limit) return bad;
              content += decoder.decode(chunk, { stream: true });
            }
            return decode(JSON.parse(content + decoder.decode()), responseModel ?? input.model, questions);
          } catch {
            return bad;
          } finally {
            if (!response.body.readableEnded) {
              response.body.once('error', () => {});
              response.body.destroy();
            }
          }
        } catch {
          return { status: 'unavailable', reason: signal.aborted ? 'cancelled' : 'provider_error' };
        }
      },
    },
  };
}

export function setup(ctx: SynaxPluginContext): void {
  ctx.bind({ type: 'provider', id: 'systemone', factory: createSystemOneProvider });
}
export default definePlugin({ manifest: manifest as PluginManifest, setup });
