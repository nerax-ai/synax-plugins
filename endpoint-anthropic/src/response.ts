import type { LanguageResponse, LanguageToolCallContent } from '@synax-ai/sdk';
import type { AnthropicMessagesResponse, AnthropicContentBlock, AnthropicThinkingBlock } from '../../provider-anthropic/src/types';

function encodeFinishReason(reason: string | null): AnthropicMessagesResponse['stop_reason'] {
  if (reason === 'stop') return 'end_turn';
  if (reason === 'length') return 'max_tokens';
  if (reason === 'tool-calls') return 'tool_use';
  return 'end_turn';
}

function getAnthropicUsageExtras(providerMetadata: LanguageResponse['providerMetadata']): Record<string, unknown> | undefined {
  const anthropic = providerMetadata?.anthropic;
  if (!anthropic || typeof anthropic !== 'object' || Array.isArray(anthropic)) return undefined;

  const usage = (anthropic as { usage?: unknown }).usage;
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return undefined;

  return usage as Record<string, unknown>;
}

export function encodeResponse(res: LanguageResponse): AnthropicMessagesResponse {
  const choice = res.choices[0];
  const content = choice?.message?.content;
  const blocks: AnthropicContentBlock[] = [];

  if (Array.isArray(content)) {
    for (const p of content) {
      if (p.type === 'text') blocks.push({ type: 'text', text: p.text });
      else if (p.type === 'reasoning') {
        const reasoningPart = p as any;
        let thinkingText = '';
        if (Array.isArray(reasoningPart.reasoning)) {
          thinkingText = reasoningPart.reasoning.map((r: any) => r.text ?? '').join('');
        } else if (typeof reasoningPart.reasoning === 'string') {
          thinkingText = reasoningPart.reasoning;
        }
        const thinkingBlock: AnthropicThinkingBlock = { type: 'thinking', thinking: thinkingText };
        if (reasoningPart.signature) thinkingBlock.signature = reasoningPart.signature;
        blocks.push(thinkingBlock);
      }
      else if (p.type === 'tool-call') {
        const tc = p as LanguageToolCallContent;
        let parsedInput = tc.input;
        if (typeof tc.input === 'string') {
          try { parsedInput = JSON.parse(tc.input); } catch { parsedInput = {}; }
        }
        blocks.push({
          type: 'tool_use',
          id: tc.toolCallId,
          name: tc.toolName,
          input: parsedInput
        });
      }
    }
  }

  const result: AnthropicMessagesResponse = {
    id: res.id,
    type: 'message',
    role: 'assistant',
    model: res.model,
    content: blocks,
    stop_reason: encodeFinishReason(choice?.finishReason ?? null),
    stop_sequence: typeof res.providerMetadata?.stop_sequence === 'string' ? res.providerMetadata.stop_sequence : null,
  };

  // Include full usage with cache breakdown
  if (res.usage) {
    const usage: NonNullable<AnthropicMessagesResponse['usage']> = {
      input_tokens: res.usage.inputTokens.total ?? 0,
      output_tokens: res.usage.outputTokens.total ?? 0,
    };
    if (res.usage.inputTokens.cacheRead !== undefined) {
      usage.cache_read_input_tokens = res.usage.inputTokens.cacheRead;
    }
    if (res.usage.inputTokens.cacheWrite !== undefined) {
      usage.cache_creation_input_tokens = res.usage.inputTokens.cacheWrite;
    }
    Object.assign(usage, getAnthropicUsageExtras(res.providerMetadata));
    result.usage = usage;
  }

  return result;
}
