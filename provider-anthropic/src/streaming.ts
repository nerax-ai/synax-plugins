import { InvalidModelStream } from '../../shared/stream-integrity';
import type { LanguageStreamPart, FinishReason, LanguageTokenUsage } from '@synax-ai/sdk';
import type { AnthropicMessagesResponse } from './types';

const STANDARD_USAGE_KEYS = new Set([
  'input_tokens',
  'output_tokens',
  'cache_read_input_tokens',
  'cache_creation_input_tokens',
]);

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  [key: string]: unknown;
}

interface AnthropicStreamEvent {
  type: string;
  index?: number;
  delta?: { type?: string; text?: string; thinking?: string; partial_json?: string; stop_reason?: string | null; stop_sequence?: string | null; signature?: string };
  content_block?: { type: string; id?: string; name?: string; text?: string; thinking?: string; signature?: string };
  message?: { id: string; model: string; usage?: AnthropicUsage };
  usage?: AnthropicUsage;
}

export function* decodeBufferedResponse(response: AnthropicMessagesResponse): Generator<LanguageStreamPart> {
  const decoder = new StreamDecoder();
  yield* decoder.handle({
    type: 'message_start',
    message: { id: response.id, model: response.model, usage: response.usage },
  });

  for (const [index, block] of response.content.entries()) {
    yield* decoder.handle({ type: 'content_block_start', index, content_block: block });
    if (block.type === 'text' && block.text) {
      yield* decoder.handle({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: block.text } });
    } else if (block.type === 'thinking' && block.thinking) {
      yield* decoder.handle({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: block.thinking } });
    } else if (block.type === 'tool_use') {
      yield* decoder.handle({
        type: 'content_block_delta',
        index,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input ?? {}) },
      });
    }
    yield* decoder.handle({ type: 'content_block_stop', index });
  }

  yield* decoder.handle({
    type: 'message_delta',
    delta: { stop_reason: response.stop_reason, stop_sequence: response.stop_sequence },
    usage: response.usage,
  });
  yield* decoder.handle({ type: 'message_stop' });
}

function decodeFinishReason(reason: string | null): FinishReason {
  if (reason === 'end_turn') return 'stop';
  if (reason === 'max_tokens') return 'length';
  if (reason === 'tool_use') return 'tool-calls';
  if (reason === 'stop_sequence') return 'stop';
  return null;
}

function extractUsageExtras(usage: AnthropicUsage | undefined): Record<string, unknown> | undefined {
  if (!usage) return undefined;

  const extras = Object.fromEntries(
    Object.entries(usage).filter(([key, value]) => !STANDARD_USAGE_KEYS.has(key) && value !== undefined),
  );

  return Object.keys(extras).length > 0 ? extras : undefined;
}

export class StreamDecoder {
  private blockIndex = 0;
  private currentTextId: string | undefined;
  private currentToolId: string | undefined;
  private currentThinkingId: string | undefined;
  private responseId: string | undefined;
  private model: string | undefined;
  private started = false;
  private finished = false;
  // Capture input tokens from message_start for inclusion in finish event
  private capturedInputTokens: number | undefined;
  private capturedCacheRead: number | undefined;
  private capturedCacheWrite: number | undefined;

  *handle(event: AnthropicStreamEvent): Generator<LanguageStreamPart> {
    if (this.finished && event.type !== 'message_stop') throw new InvalidModelStream('Unexpected event after finish');
    if (!this.started) {
      this.started = true;
      yield { type: 'stream-start' };
    }

    if (event.type === 'message_start') {
      if (event.message) {
        this.responseId = event.message.id;
        this.model = event.message.model;

        // Capture input token usage from message_start
        if (event.message.usage) {
          this.capturedInputTokens = event.message.usage.input_tokens;
          this.capturedCacheRead = event.message.usage.cache_read_input_tokens;
          this.capturedCacheWrite = event.message.usage.cache_creation_input_tokens;
        }

        yield {
          type: 'response-metadata',
          id: event.message.id,
          model: event.message.model,
          created: Math.floor(Date.now() / 1000),
        };
      }
    }

    if (event.type === 'content_block_start') {
      const block = event.content_block;
      const idx = event.index ?? this.blockIndex++;

      if (block?.type === 'text') {
        const id = `text-${idx}`;
        this.currentTextId = id;
        yield { type: 'text-start', id };
      } else if (block?.type === 'thinking') {
        const id = `thinking-${idx}`;
        this.currentThinkingId = id;
        yield { type: 'reasoning-start', id };
      } else if (block?.type === 'tool_use') {
        const id = block.id ?? `tool-${idx}`;
        this.currentToolId = id;
        yield {
          type: 'tool-input-start',
          id,
          toolName: block.name ?? '',
        };
      }
    }

    if (event.type === 'content_block_delta') {
      const delta = event.delta;

      if (delta?.type === 'text_delta' && delta.text) {
        if (this.currentTextId) {
          yield { type: 'text-delta', id: this.currentTextId, delta: delta.text };
        }
      } else if (delta?.type === 'thinking_delta' && delta.thinking) {
        if (this.currentThinkingId) {
          yield { type: 'reasoning-delta', id: this.currentThinkingId, delta: delta.thinking };
        }
      } else if (delta?.type === 'input_json_delta' && delta.partial_json) {
        if (this.currentToolId) {
          yield { type: 'tool-input-delta', id: this.currentToolId, delta: delta.partial_json };
        }
      }
    }

    if (event.type === 'content_block_stop') {
      if (this.currentTextId) {
        yield { type: 'text-end', id: this.currentTextId };
        this.currentTextId = undefined;
      }
      if (this.currentThinkingId) {
        yield { type: 'reasoning-end', id: this.currentThinkingId };
        this.currentThinkingId = undefined;
      }
      if (this.currentToolId) {
        yield { type: 'tool-input-end', id: this.currentToolId };
        this.currentToolId = undefined;
      }

      this.blockIndex++;
    }

    if (event.type === 'message_delta') {
      if (!event.delta?.stop_reason) return;
      if (this.currentToolId || this.currentTextId || this.currentThinkingId) throw new InvalidModelStream('Unclosed content block');
      if (!decodeFinishReason(event.delta.stop_reason)) throw new InvalidModelStream('Unsupported Anthropic stop reason');
      this.finished = true;
      const usage = event.usage;
      const delta = event.delta;

      const tokenUsage: LanguageTokenUsage = {
        inputTokens: {
          total: usage?.input_tokens ?? this.capturedInputTokens,
          noCache: undefined,
          cacheRead: usage?.cache_read_input_tokens ?? this.capturedCacheRead,
          cacheWrite: usage?.cache_creation_input_tokens ?? this.capturedCacheWrite,
        },
        outputTokens: {
          total: usage?.output_tokens,
          reasoning: undefined,
        },
      };

      const usageExtras = extractUsageExtras(usage);

      yield {
        type: 'finish',
        finishReason: decodeFinishReason(delta?.stop_reason ?? null),
        usage: tokenUsage,
        providerMetadata: {
          stop_sequence: delta?.stop_sequence ?? null,
          ...(usageExtras && { anthropic: { usage: usageExtras } }),
        },
      };
    }

    if (event.type === 'message_stop') {
      if (!this.finished) throw new InvalidModelStream('Missing Anthropic stop reason');
    }
  }
}
