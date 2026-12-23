import type { LanguageResponse, LanguageToolCallContent, LanguageTextContent } from '@synax-ai/sdk';

function encodeFinishReason(reason: string | null | undefined): string {
  if (reason === 'tool-calls') return 'tool_calls';
  if (reason === 'length') return 'length';
  if (reason === 'content-filter') return 'content_filter';
  return reason ?? 'stop';
}

export function encodeResponse(res: LanguageResponse) {
  const choice = res.choices[0];
  const content = choice?.message?.content;

  // Extract text content from the normalized assistant message parts.
  let textContent: string | null = null;
  if (Array.isArray(content)) {
    const textParts = content.filter((p): p is LanguageTextContent => p.type === 'text');
    if (textParts.length > 0) {
      textContent = textParts.map(p => p.text).join('');
    }
  }

  const toolCalls = Array.isArray(content)
    ? content.filter((p): p is LanguageToolCallContent => p.type === 'tool-call').map((p) => ({
        id: p.toolCallId,
        type: 'function' as const,
        function: { name: p.toolName, arguments: typeof p.input === 'string' ? p.input : JSON.stringify(p.input) },
      }))
    : undefined;

  return {
    id: res.id,
    object: 'chat.completion' as const,
    created: res.created,
    model: res.model,
    choices: [{
      index: 0,
      message: {
        role: 'assistant' as const,
        content: textContent,
        tool_calls: toolCalls?.length ? toolCalls : undefined,
      },
      finish_reason: encodeFinishReason(choice?.finishReason),
    }],
    usage: res.usage ? {
      prompt_tokens: res.usage.inputTokens.total,
      completion_tokens: res.usage.outputTokens.total,
      total_tokens: (res.usage.inputTokens.total ?? 0) + (res.usage.outputTokens.total ?? 0),
    } : undefined,
  };
}
