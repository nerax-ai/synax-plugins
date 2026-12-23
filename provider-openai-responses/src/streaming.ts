import { InvalidModelStream } from '../../shared/stream-integrity';
import type { LanguageStreamPart, LanguageTokenUsage } from '@synax-ai/sdk';
import type {
  ResponseOutputItemAddedEvent,
  ResponseOutputTextDeltaEvent,
  ResponseFunctionCallArgumentsDeltaEvent,
  ResponseOutputItemDoneEvent,
  ResponseCompletedEvent,
} from './types';

import { responseFinishReason } from './response';

export class StreamDecoder {
  private summaries = new Set<string>();
  private readonly openTools = new Set<string>();
  private toolCallIds = new Map<string, string>();
  private started = false;

  *handle(event: string, data: unknown): Generator<LanguageStreamPart> {
    if (event === 'error' || event === 'response.failed') throw new InvalidModelStream('Response failed');
    if (!this.started) {
      this.started = true;
      yield { type: 'stream-start' };
    }

    if (event === 'response.created' || event === 'response.started') {
      const resp = data as { id?: string; model?: string };
      if (resp.id) {
        yield { type: 'response-metadata', id: resp.id, model: resp.model ?? '', created: Math.floor(Date.now() / 1000) };
      }
    }

    if (event === 'response.output_item.added') {
      const { item } = data as ResponseOutputItemAddedEvent;

      if (item.type === 'message') {
        yield { type: 'text-start', id: item.id };
      } else if (item.type === 'function_call') {
        if (this.toolCallIds.has(item.id)) throw new InvalidModelStream('Duplicate response tool');
        this.openTools.add(item.id);
        this.toolCallIds.set(item.id, item.call_id);
        yield { type: 'tool-input-start', id: item.call_id, toolName: item.name };
      } else if (item.type === 'reasoning') {
        yield { type: 'reasoning-start', id: item.id };
      }
    }

    if (event === 'response.output_text.delta') {
      const { item_id, delta } = data as ResponseOutputTextDeltaEvent;
      yield { type: 'text-delta', id: item_id, delta };
    }

    if (event === 'response.function_call_arguments.delta') {
      const { item_id, delta } = data as ResponseFunctionCallArgumentsDeltaEvent;
      yield { type: 'tool-input-delta', id: this.toolCallIds.get(item_id) ?? item_id, delta };
    }

    if (event === 'response.reasoning.delta' || event === 'response.reasoning_summary_text.delta') {
      const rd = data as { item_id: string; delta: string };
      if (rd.delta) this.summaries.add(rd.item_id);
      yield { type: 'reasoning-delta', id: rd.item_id, delta: rd.delta };
    }

    if (event === 'response.output_item.done') {
      const { item } = data as ResponseOutputItemDoneEvent;

      if (item.type === 'message') {
        yield { type: 'text-end', id: item.id };
      } else if (item.type === 'function_call') {
        if (!this.openTools.delete(item.id) || this.toolCallIds.get(item.id) !== item.call_id || item.status === 'incomplete') {
          throw new InvalidModelStream('Invalid response tool end');
        }
        yield { type: 'tool-input-end', id: item.call_id };
      } else if (item.type === 'reasoning') {
        const reasoningText = item.summary?.map(s => s.text).join('\n')
          || '';
        if (reasoningText && !this.summaries.has(item.id)) {
          yield { type: 'reasoning-delta', id: item.id, delta: reasoningText };
        }
        yield { type: 'reasoning-end', id: item.id };
      }
    }

    if (event === 'response.completed' || event === 'response.incomplete') {
      if (this.openTools.size) throw new InvalidModelStream('Unclosed response tool');
      const { response } = data as ResponseCompletedEvent;

      let usage: LanguageTokenUsage = {
        inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: undefined, reasoning: undefined },
      };

      if (response.usage) {
        usage = {
          inputTokens: {
            total: response.usage.input_tokens,
            noCache: undefined,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: {
            total: response.usage.output_tokens,
            reasoning: response.usage.output_tokens_details?.reasoning_tokens,
          },
        };
      }

      yield {
        type: 'finish',
        finishReason: responseFinishReason(event === 'response.incomplete' ? { ...response, status: 'incomplete' } : response, this.toolCallIds.size > 0),
        usage,
      };
    }
  }
}
