export function parseProviderOptions(
  options: Readonly<Record<string, unknown>>,
): { apiKey: string; baseURL: string; proxy?: string } {
  const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
  if (!apiKey) throw new Error('Provider API key is required');
  if (typeof options.baseURL !== 'string' || !options.baseURL.trim()) throw new Error('Provider baseURL is required');
  if (options.proxy !== undefined && typeof options.proxy !== 'string') throw new Error('Provider proxy must be a URL string');
  return {
    apiKey,
    baseURL: options.baseURL.trim(),
    ...(typeof options.proxy === 'string' && options.proxy.trim() ? { proxy: options.proxy.trim() } : {}),
  };
}
