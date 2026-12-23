import { parseProviderOptions as parseCommonOptions } from '../../shared/provider-options';

export function parseProviderOptions(options: Readonly<Record<string, unknown>>) {
  const common = parseCommonOptions(options);
  if (options.streaming !== undefined && typeof options.streaming !== 'boolean') {
    throw new Error('Provider streaming option must be a boolean');
  }
  return { ...common, streaming: options.streaming !== false };
}
