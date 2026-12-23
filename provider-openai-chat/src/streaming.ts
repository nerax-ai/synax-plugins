import { decodeUsage } from './response';
import { InvalidModelStream, parseFrame } from '../../shared/stream-integrity';
import type { LanguageStreamPart, FinishReason } from '@synax-ai/sdk';
import type { OpenAIStreamChunk } from './types';

function decodeFinishReason(reason: string | null): FinishReason {
  if (reason === 'stop') return 'stop';
  if (reason === 'length') return 'length';
  if (reason === 'tool_calls') return 'tool-calls';
  if (reason === 'content_filter') return 'content-filter';
  return null;
}

export class StreamDecoder {
  private readonly toolCallIndex = new Map<number, string>();
  private textId?: string;
  private started = false;

  private reason?: FinishReason;
  private usage?: OpenAIStreamChunk['usage'];

  *decode(data: string): Generator<LanguageStreamPart> {
    const chunk = parseFrame(data) as unknown as OpenAIStreamChunk;
    if (!Array.isArray(chunk.choices)) throw new InvalidModelStream('Missing chat choices');
    if (chunk.usage) {
      if (this.usage && (this.usage.prompt_tokens !== chunk.usage.prompt_tokens ||
        this.usage.completion_tokens !== chunk.usage.completion_tokens)) throw new InvalidModelStream('Conflicting usage frames');
      this.usage = chunk.usage;
    }
    if (this.reason && chunk.choices.length) throw new InvalidModelStream('Choice after finish');

    if (!this.started) {
      this.started = true;
      yield { type: 'stream-start' };
      yield {
        type: 'response-metadata',
        id: chunk.id,
        model: chunk.model,
        created: chunk.created,
      };
    }

    const choice = chunk.choices[0];
    if (!choice) return;

    const delta = choice.delta;
    if (!delta || (delta.content != null && typeof delta.content !== 'string')) throw new InvalidModelStream('Invalid chat delta');

    // Handle text content
    if (delta.content) {
      if (!this.textId) {
        this.textId = `text-${Date.now()}`;
        yield { type: 'text-start', id: this.textId };
      }
      yield { type: 'text-delta', id: this.textId, delta: delta.content };
    }

    // Handle tool calls
    if (delta.tool_calls) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index;

        if (tc.id) {
          if (this.toolCallIndex.has(idx) || !tc.function?.name) throw new InvalidModelStream('Invalid tool call');
          this.toolCallIndex.set(idx, tc.id);
          yield { type: 'tool-input-start', id: tc.id, toolName: tc.function.name };
        }
        if (tc.function?.arguments) {
          const id = this.toolCallIndex.get(idx);
          if (!id) throw new InvalidModelStream('Unknown tool call');
          yield { type: 'tool-input-delta', id, delta: tc.function.arguments };
        }
      }
    }

    if (choice.finish_reason) {
      this.reason = decodeFinishReason(choice.finish_reason);
      if (!this.reason) throw new InvalidModelStream('Unknown chat finish reason');
      // Chat has no explicit tool-end event. Never synthesize one from truncation.
      if ((this.reason === 'tool-calls') !== (this.toolCallIndex.size > 0)) throw new InvalidModelStream('Incomplete chat tool call');
      if (this.textId) yield { type: 'text-end', id: this.textId };
      for (const id of this.toolCallIndex.values()) yield { type: 'tool-input-end', id };
    }
  }

  // Usage may be a separate choices: [] frame just before [DONE].
  *finish(): Generator<LanguageStreamPart> {
    if (!this.reason) throw new InvalidModelStream('Missing chat finish reason');
    yield {
      type: 'finish', finishReason: this.reason,
      usage: decodeUsage(this.usage),
    };
  }
}
