import { describe, expect, test } from 'bun:test';
import { responseFailedEvent, StreamEncoder } from '../src/responses/streaming';

describe('OpenAI responses streaming encoding', () => {
  test('includes completed output items in response.completed', () => {
    const encoder = new StreamEncoder();
    encoder.encode({ type: 'text-start', id: 'msg_1' }, 'test-model', 'resp_1');
    encoder.encode({ type: 'text-delta', id: 'msg_1', delta: 'hello' }, 'test-model', 'resp_1');
    encoder.encode({ type: 'text-end', id: 'msg_1' }, 'test-model', 'resp_1');
    const event = encoder.encode({
      type: 'finish',
      finishReason: 'stop',
      usage: {
        inputTokens: {
          total: 1,
          noCache: undefined,
          cacheRead: undefined,
          cacheWrite: undefined,
        },
        outputTokens: { total: 1, reasoning: undefined },
      },
    }, 'test-model', 'resp_1')!;
    const data = JSON.parse(event.trim().split('\n')[1]!.slice('data: '.length));

    expect(data.response).toMatchObject({
      id: 'resp_1',
      object: 'response',
      model: 'test-model',
      status: 'completed',
      output: [{
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: 'hello' }],
      }],
    });
  });

  test('emits a response.failed event for stream errors', () => {
    const event = responseFailedEvent('resp_1', 'test-model', {
      code: '401',
      message: 'Unauthorized',
    });

    const [eventLine, dataLine] = event.trim().split('\n');
    const data = JSON.parse(dataLine!.slice('data: '.length));

    expect(eventLine).toBe('event: response.failed');
    expect(data).toEqual({
      type: 'response.failed',
      response: {
        id: 'resp_1',
        object: 'response',
        created_at: expect.any(Number),
        model: 'test-model',
        status: 'failed',
        error: {
          code: '401',
          message: 'Unauthorized',
        },
      },
    });
  });
});
