import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, connect as netConnect, isIP } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { Agent } from 'undici/index.js';

export interface ResolvedHostAddress {
  address: string;
  family: 4 | 6;
}

export type HostResolver = (hostname: string) => Promise<readonly ResolvedHostAddress[]>;

export interface PinnedDispatcher {
  dispatch(options: any, handler: any): boolean;
  close(): Promise<void>;
}

export interface PinnedTransportTarget {
  baseURL: URL;
  urlClass: string;
  dispatcher: PinnedDispatcher;
}

interface ResolvedTarget {
  url: URL;
  address: string;
  family: 4 | 6;
  proxyAuthority?: string;
}

const forbiddenAddresses = createForbiddenAddressList();
const CONNECT_TIMEOUT_MS = 10_000;
const MAX_PROXY_RESPONSE_BYTES = 16 * 1024;

export async function createPinnedTransportTarget(
  baseURLValue: string,
  proxyValue?: string,
  resolveHost: HostResolver = defaultHostResolver,
): Promise<PinnedTransportTarget> {
  const originalBaseURL = validateBaseURL(baseURLValue);
  const originalProxyURL = proxyValue ? validateProxyURL(proxyValue) : undefined;
  const target = await resolveTarget(originalBaseURL, 'Provider baseURL', resolveHost, {
    delegateProxyFakeIp: Boolean(originalProxyURL && isExplicitLoopbackHost(originalProxyURL.hostname)),
  });
  const proxy = originalProxyURL
    ? await resolveTarget(originalProxyURL, 'Provider proxy', resolveHost)
    : undefined;
  const dispatcher = new Agent({
    connect: proxy ? createProxyConnector(target, proxy) : createDirectConnector(target),
  });

  return {
    baseURL: originalBaseURL,
    urlClass: classifyURL(originalBaseURL),
    dispatcher,
  };
}

export async function defaultHostResolver(hostname: string): Promise<readonly ResolvedHostAddress[]> {
  const records = await dnsLookup(hostname, { all: true, verbatim: true });
  return records.map((record) => {
    if (record.family !== 4 && record.family !== 6) throw new Error('DNS returned an unsupported address family');
    return { address: record.address, family: record.family };
  });
}

function validateBaseURL(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Provider baseURL is invalid');
  }
  if (url.username || url.password) throw new Error('Provider baseURL must not contain user information');
  if (url.search || url.hash) throw new Error('Provider baseURL must not contain query or fragment data');
  const loopback = isExplicitLoopbackHost(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error('Provider baseURL must use HTTPS (loopback HTTP is fixture-only)');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

function validateProxyURL(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Provider proxy is invalid');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Provider proxy must use HTTP or HTTPS');
  if (url.username || url.password) throw new Error('Provider proxy must not contain user information');
  if (url.search || url.hash) throw new Error('Provider proxy must not contain query or fragment data');
  return url;
}

async function resolveTarget(
  url: URL,
  label: string,
  resolveHost: HostResolver,
  options: { delegateProxyFakeIp?: boolean } = {},
): Promise<ResolvedTarget> {
  const hostname = normalizeHostname(url.hostname);
  const family = isIP(hostname);
  let addresses: readonly ResolvedHostAddress[];
  try {
    addresses = family ? [{ address: hostname, family: family as 4 | 6 }] : await resolveHost(hostname);
  } catch {
    throw new Error(`${label} DNS resolution failed`);
  }
  if (addresses.length === 0) throw new Error(`${label} DNS resolution returned no addresses`);
  for (const record of addresses) validateResolvedAddress(record, label);

  const explicitLoopback = isExplicitLoopbackHost(hostname);
  if (explicitLoopback) {
    if (addresses.some((record) => !isLoopbackAddress(record.address, record.family))) {
      throw new Error(`${label} loopback host resolved to a non-loopback address`);
    }
  } else if (addresses.some((record) => isNonPublicAddress(record.address, record.family))) {
    const delegateProxyFakeIp =
      options.delegateProxyFakeIp === true &&
      isIP(hostname) === 0 &&
      addresses.every((record) => isProxyFakeIpAddress(record.address, record.family));
    if (!delegateProxyFakeIp) throw new Error(`${label} DNS resolved to a non-public address`);
    return { url, ...addresses[0]!, proxyAuthority: hostname };
  }

  return { url, ...addresses[0]! };
}

function createDirectConnector(target: ResolvedTarget) {
  return (_options: any, callback: any): void => {
    const port = portFor(target.url);
    const hostname = normalizeHostname(target.url.hostname);
    const socket =
      target.url.protocol === 'https:'
        ? tlsConnect({
            host: target.address,
            port,
            servername: isIP(hostname) === 0 ? hostname : undefined,
            ALPNProtocols: ['http/1.1'],
          })
        : netConnect({ host: target.address, port });
    settleConnectedSocket(socket, target.url.protocol === 'https:' ? 'secureConnect' : 'connect', callback);
  };
}

function createProxyConnector(target: ResolvedTarget, proxy: ResolvedTarget) {
  return (_options: any, callback: any): void => {
    const proxyHostname = normalizeHostname(proxy.url.hostname);
    const proxySocket =
      proxy.url.protocol === 'https:'
        ? tlsConnect({
            host: proxy.address,
            port: portFor(proxy.url),
            servername: isIP(proxyHostname) === 0 ? proxyHostname : undefined,
            ALPNProtocols: ['http/1.1'],
          })
        : netConnect({ host: proxy.address, port: portFor(proxy.url) });
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error: Error | null, socket: any = null): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      proxySocket.removeListener('error', fail);
      if (error) {
        proxySocket.destroy();
        callback(error, null);
      } else {
        callback(null, socket);
      }
    };
    const fail = (error: Error): void => finish(error);
    proxySocket.once('error', fail);
    timer = setTimeout(() => fail(new Error('Provider proxy CONNECT timed out')), CONNECT_TIMEOUT_MS);

    proxySocket.once(proxy.url.protocol === 'https:' ? 'secureConnect' : 'connect', () => {
      const authority = formatAuthority(target.proxyAuthority ?? target.address, portFor(target.url));
      proxySocket.write(
        `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nProxy-Connection: keep-alive\r\n\r\n`,
      );
      let response = Buffer.alloc(0);
      const onData = (chunk: Buffer): void => {
        response = Buffer.concat([response, chunk]);
        if (response.byteLength > MAX_PROXY_RESPONSE_BYTES) {
          proxySocket.removeListener('data', onData);
          fail(new Error('Provider proxy response headers are too large'));
          return;
        }
        const boundary = response.indexOf('\r\n\r\n');
        if (boundary < 0) return;
        proxySocket.removeListener('data', onData);
        const headers = response.subarray(0, boundary).toString('latin1');
        if (!/^HTTP\/1\.[01] 200\b/.test(headers)) {
          fail(new Error('Provider proxy refused the pinned CONNECT target'));
          return;
        }
        const remainder = response.subarray(boundary + 4);
        if (remainder.byteLength > 0) proxySocket.unshift(remainder);
        if (target.url.protocol !== 'https:') {
          finish(null, proxySocket);
          return;
        }
        const targetHostname = normalizeHostname(target.url.hostname);
        const targetSocket = tlsConnect({
          socket: proxySocket,
          servername: isIP(targetHostname) === 0 ? targetHostname : undefined,
          ALPNProtocols: ['http/1.1'],
        });
        targetSocket.once('error', fail);
        targetSocket.once('secureConnect', () => {
          targetSocket.removeListener('error', fail);
          finish(null, targetSocket);
        });
      };
      proxySocket.on('data', onData);
    });
  };
}

function settleConnectedSocket(socket: any, event: 'connect' | 'secureConnect', callback: any): void {
  let settled = false;
  const timer = setTimeout(() => finish(new Error('Provider connection timed out')), CONNECT_TIMEOUT_MS);
  const finish = (error: Error | null): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    socket.removeListener('error', onError);
    if (error) {
      socket.destroy();
      callback(error, null);
    } else {
      callback(null, socket);
    }
  };
  const onError = (error: Error): void => finish(error);
  socket.once('error', onError);
  socket.once(event, () => finish(null));
}

function validateResolvedAddress(record: ResolvedHostAddress, label: string): void {
  const family = isIP(record.address);
  if ((family !== 4 && family !== 6) || family !== record.family) {
    throw new Error(`${label} DNS returned an invalid address`);
  }
}

function isExplicitLoopbackHost(hostname: string): boolean {
  const host = normalizeHostname(hostname).toLowerCase();
  const family = isIP(host);
  return host === 'localhost' || (family !== 0 && isLoopbackAddress(host, family as 4 | 6));
}

function isLoopbackAddress(address: string, family: 4 | 6): boolean {
  if (family === 4) return address.startsWith('127.');
  return normalizeHostname(address).toLowerCase() === '::1';
}

function isNonPublicAddress(address: string, family: 4 | 6): boolean {
  if (family === 6 && normalizeHostname(address).toLowerCase().startsWith('::ffff:')) return true;
  return forbiddenAddresses.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

function isProxyFakeIpAddress(address: string, family: 4 | 6): boolean {
  return family === 4 && proxyFakeAddresses.check(address, 'ipv4');
}

function normalizeHostname(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, '');
}

function portFor(url: URL): number {
  return Number(url.port || (url.protocol === 'https:' ? 443 : 80));
}

function formatAuthority(address: string, port: number): string {
  return `${isIP(address) === 6 ? `[${address}]` : address}:${port}`;
}

function classifyURL(url: URL): string {
  return isExplicitLoopbackHost(url.hostname)
    ? `loopback-${url.protocol.slice(0, -1)}`
    : `public-${url.protocol.slice(0, -1)}`;
}

function createForbiddenAddressList(): BlockList {
  const list = new BlockList();
  for (const [network, prefix] of [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
  ] as const) {
    list.addSubnet(network, prefix, 'ipv4');
  }
  for (const [network, prefix] of [
    ['::', 128],
    ['::1', 128],
    ['100::', 64],
    ['2001:db8::', 32],
    ['fc00::', 7],
    ['fe80::', 10],
    ['ff00::', 8],
  ] as const) {
    list.addSubnet(network, prefix, 'ipv6');
  }
  return list;
}

const proxyFakeAddresses = new BlockList();
proxyFakeAddresses.addSubnet('198.18.0.0', 15, 'ipv4');
