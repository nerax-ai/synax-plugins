import type { LanguageModel, LanguageModelCapabilities, LanguageModelModality } from '@synax-ai/sdk';
import type { ProviderTransport } from './provider-transport';

const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const label = (v: unknown) =>
  typeof v === 'string' && v.trim() && v.length <= 256 && !/[\x00-\x1f\x7f]/.test(v) ? v.trim() : undefined;
const positive = (x: unknown) => (typeof x === 'number' && Number.isSafeInteger(x) && x > 0 ? x : undefined);
const modes = new Set<string>(['text', 'image', 'audio', 'video', 'pdf', 'file']);
function readModes(value: unknown): LanguageModelModality[] | undefined {
  if (!Array.isArray(value) || !value.length || !value.every((m) => modes.has(m))) return;
  return Array.from(new Set<LanguageModelModality>(value));
}
function candidate(item: unknown): LanguageModel {
  if (!record(item)) throw Error('Invalid model');
  const id = label(item.id);
  if (!id) throw Error('Missing model id');
  const model: LanguageModel = {
    id,
    name: label(item.display_name) ?? label(item.name) ?? id,
  };
  const owner = label(item.owned_by);
  if (owner) model.ownedBy = owner;
  const family = label(item.family);
  if (family) model.family = family;
  const architecture = record(item.architecture) ? item.architecture : {};
  const input = readModes(item.input_modalities ?? architecture.input_modalities);
  const outModes = readModes(item.output_modalities ?? architecture.output_modalities);
  if (input || outModes)
    model.modalities = {
      ...(input && { input }),
      ...(outModes && { output: outModes }),
    };
  const limits = record(item.limits) ? item.limits : {};
  const top = record(item.top_provider) ? item.top_provider : {};
  const context = positive(item.context_window ?? limits.context ?? item.context_length);
  const output = positive(item.max_output_tokens ?? limits.output ?? top.max_completion_tokens ?? item.max_tokens);
  if (context || output)
    model.limits = {
      ...(context ? { context } : {}),
      ...(output ? { output } : {}),
    };
  const caps: LanguageModelCapabilities = {};
  // An omitted request parameter is not a negative declaration. Explicit flags take precedence.
  if (Array.isArray(item.supported_parameters)) {
    const params = new Set(item.supported_parameters);
    if (params.has('tools')) caps.tools = true;
    if (params.has('temperature')) caps.temperature = true;
    if (params.has('structured_outputs')) caps.jsonSchema = true;
    if (params.has('reasoning') || params.has('reasoning_effort')) caps.reasoning = true;
  }
  if (record(item.capabilities)) {
    for (const key of ['tools', 'streaming', 'temperature', 'reasoning', 'attachment', 'jsonSchema'] as const) {
      const raw =
        item.capabilities[key] ??
        (key === 'jsonSchema'
          ? item.capabilities.structured_outputs
          : key === 'reasoning'
            ? item.capabilities.thinking
            : undefined);
      const v = record(raw) ? raw.supported : raw;
      if (typeof v === 'boolean') caps[key] = v;
    }
  }
  if (Object.keys(caps).length) model.capabilities = caps;
  return model;
}

export async function discoverModels(
  transport: ProviderTransport,
  apiKey: string,
  anthropic: boolean,
  signal?: AbortSignal,
) {
  const headers: Record<string, string> = anthropic
    ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
    : { Authorization: 'Bearer ' + apiKey };
  const deadline = AbortSignal.timeout(10000);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const result = new Map<string, LanguageModel>();
  const cursors = new Set<string>();
  let path = anthropic ? '/v1/models' : '/models';
  for (;;) {
    const page = await transport.getCatalog(path, headers, stop);
    if (!record(page) || !Array.isArray(page.data) || page.data.length > 2000) throw Error('Invalid model list');
    for (const raw of page.data) {
      const row = candidate(raw);
      if (
        result.size >= 2000 ||
        result.has(row.id) ||
        [row.id, row.name, row.ownedBy, row.family].some((s) => s?.includes(apiKey))
      )
        throw Error('Invalid model list');
      result.set(row.id, row);
    }
    if (!anthropic || page.has_more !== true) break;
    const next = label(page.last_id);
    if (!next || cursors.has(next) || cursors.size >= 19) throw Error('Invalid model pagination');
    cursors.add(next);
    path = '/v1/models?after_id=' + encodeURIComponent(next);
  }
  return Array.from(result.values());
}
