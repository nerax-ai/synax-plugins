import { decodeFormat, type ChatFormat } from '../../../shared/openai-format';
import type { LanguageRequest, LanguageMessage, LanguageToolCallContent, LanguageTextContent, LanguageFileContent, LanguageToolChoice, JSONSchema } from '@synax-ai/sdk';

export interface OpenAIToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface OpenAIMessage {
  role: string;
  content?: string | null | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string; detail?: string } }>;
  tool_calls?: OpenAIToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface OpenAIChatRequest {
  model: string;
  messages?: OpenAIMessage[];
  max_tokens?: number;
  max_completion_tokens?: number;
  temperature?: number;
  top_p?: number;
  stop?: string | string[];
  tools?: Array<{ type?: string; name?: string; description?: string; inputSchema?: JSONSchema; function?: { name: string; description?: string; parameters?: JSONSchema } }>;
  response_format?: ChatFormat;
  tool_choice?: LanguageToolChoice;
  seed?: number;
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
}

function decodeMessages(messages: OpenAIMessage[]): LanguageMessage[] {
  return messages.map((m): LanguageMessage => {
    if (m.role === 'tool') {
      return {
        role: 'tool',
        content: [{
          type: 'tool-result',
          toolCallId: m.tool_call_id ?? '',
          toolName: m.name ?? '',
          output: typeof m.content === 'string'
            ? { type: 'text', value: m.content }
            : { type: 'text', value: m.content ? JSON.stringify(m.content) : '' }
        }],
      };
    }
    if (m.role === 'assistant' && m.tool_calls) {
      return {
        role: 'assistant',
        content: [
          ...(typeof m.content === 'string' && m.content ? [{ type: 'text' as const, text: m.content }] : []),
          ...m.tool_calls.map((tc): LanguageToolCallContent => ({
          type: 'tool-call',
          toolCallId: tc.id,
          toolName: tc.function.name,
          input: tc.function.arguments,
        })),
        ],
      };
    }
    const content: Array<LanguageTextContent | LanguageFileContent> = Array.isArray(m.content)
      ? m.content.map((part) => part.type === 'image_url'
        ? { type: 'file', data: part.image_url.url, mediaType: part.image_url.url.match(/^data:([^;,]+)/)?.[1] ?? 'image/jpeg' }
        : { type: 'text', text: part.text })
      : [{ type: 'text', text: m.content ?? '' }];
    return { role: m.role === 'developer' ? 'system' : m.role, content } as LanguageMessage;
  });
}

export function decodeRequest(body: Partial<OpenAIChatRequest>): LanguageRequest {
  return {
    model: body.model ?? '',
    messages: decodeMessages(body.messages ?? []),
    maxOutputTokens: body.max_tokens ?? body.max_completion_tokens,
    temperature: body.temperature ?? undefined,
    topP: body.top_p ?? undefined,
    stopSequences: body.stop ? (Array.isArray(body.stop) ? body.stop : [body.stop]) : undefined,
    tools: body.tools?.map((t) => ({
      type: 'function',
      name: t.function?.name ?? t.name ?? '',
      description: t.function?.description ?? t.description,
      inputSchema: t.function?.parameters ?? t.inputSchema,
    })),
    responseFormat: decodeFormat(body.response_format, 'chat'),
    toolChoice: body.tool_choice,
    seed: body.seed ?? undefined,
  };
}
