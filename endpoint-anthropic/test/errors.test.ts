import { describe, expect, test } from 'bun:test';
import { GatewayRejectionError } from '@synax-ai/sdk';
import { anthropicErrorBody, anthropicErrorStatus } from '../src/errors';
import { errorEvent } from '../src/streaming';

describe('Anthropic error encoding', () => {
  test('redacts ordinary errors as Anthropic api errors', () => {
    expect(anthropicErrorStatus({ statusCode: 401, message: 'Unauthorized' })).toBe(401);
    expect(anthropicErrorBody({ statusCode: 401, message: 'Unauthorized' })).toEqual({
      type: 'error',
      error: {
        type: 'api_error',
        message: 'Internal Server Error',
      },
    });
  });

  test('maps gateway rejections to Anthropic status and error types', () => {
    const error = new GatewayRejectionError({
      kind: 'throttle',
      reason: 'minute limit exceeded',
      retryAfterMs: 1_000,
    });

    expect(anthropicErrorStatus(error)).toBe(429);
    expect(anthropicErrorBody(error)).toEqual({
      type: 'error',
      error: {
        type: 'rate_limit_error',
        message: 'minute limit exceeded',
      },
    });
  });

  test('preserves gateway rejection details in streaming error events', () => {
    const event = errorEvent(
      new GatewayRejectionError({
        kind: 'deny',
        reason: 'caller is not authorized',
      }),
    );
    const [eventLine, dataLine] = event.trim().split('\n');
    const data = JSON.parse(dataLine!.slice('data: '.length));

    expect(eventLine).toBe('event: error');
    expect(data).toEqual({
      type: 'error',
      error: {
        type: 'permission_error',
        message: 'caller is not authorized',
      },
    });
  });
});
