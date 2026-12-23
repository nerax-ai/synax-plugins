/** An upstream protocol violation is not a transient transport interruption. */
export class InvalidModelStream extends Error {
  readonly retryable = false;
  readonly code = 'incomplete_model_stream';
}

export function parseFrame(data: string): Record<string, unknown> {
  let value: unknown;
  try { value = JSON.parse(data); }
  catch { throw new InvalidModelStream('Invalid JSON in model stream'); }
  if (!value || typeof value !== 'object' || Array.isArray(value) || ('error' in value && value.error)) {
    throw new InvalidModelStream('Invalid model stream frame');
  }
  return value as Record<string, unknown>;
}

export async function* streamEvents(lines: AsyncIterable<string>) {
  let name = '';
  for await (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) { name = ''; continue; }
    if (trimmed.startsWith('event:')) name = trimmed.slice(6).trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (payload === '[DONE]') return;
    const data = parseFrame(payload);
    const event = name || data.type;
    if (typeof event !== 'string' || !event || event === 'error' || (data.type && data.type !== event)) {
      throw new InvalidModelStream('Invalid model stream event');
    }
    yield { event, data };
    name = '';
  }
}
