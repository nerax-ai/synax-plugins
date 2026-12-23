import type { JSONSchema, LanguageResponseFormat } from '@synax-ai/sdk';

interface SchemaFormat {
  name: string;
  schema: JSONSchema;
  strict?: boolean;
  description?: string;
}

type SimpleFormat = { type: 'text' | 'json_object' };
export type ChatFormat = SimpleFormat | { type: 'json_schema'; json_schema: SchemaFormat };
export type ResponsesFormat = SimpleFormat | ({ type: 'json_schema' } & SchemaFormat);

export class InvalidOutputFormat extends Error {
  readonly statusCode = 400;
}

export function decodeFormat(format: ChatFormat | ResponsesFormat | null | undefined, protocol: 'chat' | 'responses'): LanguageResponseFormat | undefined {
  if (format == null) return undefined;
  if (format.type === 'text') return { type: 'text' };
  if (format.type === 'json_object') return { type: 'json-object' };
  if (format.type === 'json_schema') {
    const spec = 'json_schema' in format
      ? protocol === 'chat' && format.json_schema
      : protocol === 'responses' && format;
    if (spec && typeof spec.name === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(spec.name)
      && spec.schema && typeof spec.schema === 'object' && !Array.isArray(spec.schema)
      && (spec.strict == null || typeof spec.strict === 'boolean')
      && (spec.description == null || typeof spec.description === 'string')) {
      return { type: 'json-schema', name: spec.name, schema: spec.schema,
        strict: spec.strict ?? undefined, description: spec.description ?? undefined };
    }
  }
  throw new InvalidOutputFormat(protocol === 'chat' ? 'Invalid response_format' : 'Invalid text.format');
}

export function encodeSchema(format: LanguageResponseFormat, schema: JSONSchema): SchemaFormat {
  return { name: format.name || 'schema', schema, strict: format.strict, description: format.description };
}
