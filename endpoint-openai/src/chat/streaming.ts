import type { LanguageStreamPart } from '@synax-ai/sdk';

function encodeFinishReason(reason: string | null | undefined): string {
  if (reason === 'tool-calls') return 'tool_calls';
  if (reason === 'content-filter') return 'content_filter';
  return reason ?? 'stop';
}

export function encodeStreamPart(part: LanguageStreamPart, model: string, id: string, includeUsage = false): string | null {
  const frame = (choices: unknown[], usage?: object) =>
    `data: ${JSON.stringify({
      id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000),
      model, choices, usage,
    })}\n\n`;
  const chunk = (delta: object, finish_reason: string | null = null) =>
    frame([{ index: 0, delta, finish_reason }]);

  // Note: OpenAI Chat Completions API doesn't support reasoning in streaming
  // So we skip reasoning events here (only Responses API supports it)

  if (part.type === 'text-delta') return chunk({ content: part.delta });
  if (part.type === 'tool-input-start') return chunk({ tool_calls: [{ index: 0, id: part.id, type: 'function', function: { name: part.toolName, arguments: '' } }] });
  if (part.type === 'tool-input-delta') return chunk({ tool_calls: [{ index: 0, function: { arguments: part.delta } }] });
  if (part.type === 'tool-input-end') return null;
  if (part.type === 'finish') {
    const finish = chunk({}, encodeFinishReason(part.finishReason));
    if (!includeUsage || !part.usage) return finish;
    const { inputTokens: input, outputTokens: output } = part.usage;
    if (input.total == null || output.total == null) return finish;
    return finish + frame([], {
      prompt_tokens: input.total,
      completion_tokens: output.total,
      total_tokens: input.total + output.total,
      prompt_tokens_details: input.cacheRead != null ? { cached_tokens: input.cacheRead } : undefined,
      completion_tokens_details: output.reasoning != null ? { reasoning_tokens: output.reasoning } : undefined,
    });
  }
  return null;
}
