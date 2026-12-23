import { decodeFormat } from '../../../shared/openai-format';
import type { LanguageRequest, LanguageMessage, LanguageFileContent, LanguageTextContent, LanguageToolResultOutput, LanguageTool, JSONSchema } from '@synax-ai/sdk';
import type { OpenAIResponsesRequest as ProviderRequest, ResponsesContentPart } from '../../../provider-openai-responses/src/types';

export interface ResponsesMessageInput { type?: 'message'; role: 'system' | 'developer' | 'user' | 'assistant'; content: string | ResponsesContentPart[] }
export type ResponsesInput = ResponsesMessageInput
  | { type: 'function_call'; call_id: string; name: string; arguments: string }
  | { type: 'function_call_output'; call_id: string; name?: string; output: string | LanguageToolResultOutput };
export interface OpenAIResponsesRequest extends Omit<ProviderRequest, 'input' | 'tools'> {
  input: string | ResponsesInput[];
  tools?: Array<LanguageTool & { parameters?: JSONSchema }>;
  top_k?: number;
  prompt_cache_key?: string;
}

function decodeInput(input: OpenAIResponsesRequest['input']): LanguageMessage[] {
  if (typeof input === 'string') return [{ role: 'user', content: [{ type: 'text', text: input }] }];
  if (!Array.isArray(input)) return [];

  // First pass: collect all tool call names
  const toolCallNames = new Map<string, string>();
  for (const item of input) {
    if (item.type === 'function_call' && item.call_id && item.name) {
      toolCallNames.set(item.call_id, item.name);
    }
  }

  return input.map((item): LanguageMessage | null => {
    const { type } = item;

    if (type === 'function_call') {
      return { role: 'assistant', content: [{ type: 'tool-call', toolCallId: item.call_id, toolName: item.name, input: item.arguments }] };
    }
    if (type === 'function_call_output') {
      const { output, name, call_id } = item;
      let output_result: LanguageToolResultOutput;
      if (typeof output === 'string') {
        try {
          const parsed = JSON.parse(output);
          output_result = { type: 'json' as const, value: parsed };
        } catch {
          output_result = { type: 'text' as const, value: output };
        }
      } else {
        output_result = output ?? { type: 'text' as const, value: '' };
      }
      const toolName = name || toolCallNames.get(call_id) || '';
      return { role: 'tool', content: [{ type: 'tool-result', toolCallId: call_id, toolName, output: output_result }] };
    }

    if (type === 'message' || 'role' in item) {
      const { role, content } = item;
      const isDeveloper = role === 'developer';
      const normalizedRole = isDeveloper ? 'system' : role;

      let msg: LanguageMessage;
      if (Array.isArray(content)) {
        const parts: Array<LanguageTextContent | LanguageFileContent> = content.map((part) => part.type === 'input_image'
          ? { type: 'file', data: part.image_url, mediaType: part.image_url.match(/^data:([^;,]+)/)?.[1] ?? 'image/jpeg' }
          : { type: 'text', text: part.text });

        if (parts.length === 0) {
          return null;
        }

        msg = { role: normalizedRole, content: parts } as LanguageMessage;
      } else {
        msg = { role: normalizedRole, content: [{ type: 'text' as const, text: String(content || '') }] };
      }

      if (isDeveloper) {
        msg.providerMetadata = { openai: { originalRole: 'developer' } };
      }

      return msg;
    }
    return { role: 'user', content: [{ type: 'text' as const, text: '' }] };
  }).filter((msg): msg is LanguageMessage => msg !== null);
}

export function decodeRequest(body: OpenAIResponsesRequest): LanguageRequest {
  const tools = body.tools?.map((tool) => tool.type === 'function'
    ? { ...tool, inputSchema: tool.inputSchema ?? tool.parameters }
    : tool);

  const messages = decodeInput(body.input);
  if (body.instructions) {
    messages.unshift({ role: 'system', content: [{ type: 'text' as const, text: body.instructions }] } as LanguageMessage);
  }

  const req: LanguageRequest = {
    model: body.model,
    messages,
    maxOutputTokens: body.max_output_tokens ?? undefined,
    temperature: body.temperature ?? undefined,
    topP: body.top_p ?? undefined,
    topK: body.top_k ?? undefined,
    frequencyPenalty: body.frequency_penalty ?? undefined,
    presencePenalty: body.presence_penalty ?? undefined,
    stopSequences: body.stop ?? undefined,
    seed: body.seed ?? undefined,
    tools,
    responseFormat: decodeFormat(body.text?.format, 'responses'),
    toolChoice: typeof body.tool_choice === 'object' ? { type: 'function', function: { name: body.tool_choice.name } } : body.tool_choice,
  };

  // Build provider options
  const openaiOptions: Record<string, unknown> = {};
  if (body.instructions) openaiOptions.instructions = body.instructions;
  if (body.parallel_tool_calls !== undefined) openaiOptions.parallelToolCalls = body.parallel_tool_calls;
  if (body.reasoning !== undefined) openaiOptions.reasoning = body.reasoning;
  if (body.store !== undefined) openaiOptions.store = body.store;
  if (body.include) openaiOptions.include = body.include;
  if (body.prompt_cache_key) openaiOptions.promptCacheKey = body.prompt_cache_key;

  if (Object.keys(openaiOptions).length > 0) {
    req.providerOptions = { openai: openaiOptions };
  }

  return req;
}
