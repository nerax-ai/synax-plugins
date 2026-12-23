import { describe, expect, test } from 'bun:test';
import { GatewayRejectionError } from '@synax-ai/sdk';
import { errorStatus, openAIErrorBody, openAIErrorSSE } from '../src/errors';

describe('OpenAI error encoding', () => {
  test('redacts ordinary non-streaming errors as OpenAI JSON errors', () => {
    expect(openAIErrorBody({ statusCode: 401, message: 'Unauthorized' })).toEqual({
      error: {
        message: 'Internal Server Error',
        type: 'api_error',
        param: null,
        code: '401',
      },
    });
  });

  test('redacts ordinary streaming errors in SSE data events', () => {
    const dataLine = openAIErrorSSE({ status: 500, message: 'Upstream failed' }).trim();
    const data = JSON.parse(dataLine.slice('data: '.length));

    expect(data).toEqual({
      error: {
        message: 'Internal Server Error',
        type: 'api_error',
        param: null,
        code: '500',
      },
    });
  });

  test('maps gateway rejections to OpenAI-compatible error details', () => {
    const error = new GatewayRejectionError({
      kind: 'throttle',
      reason: 'minute limit exceeded',
      retryAfterMs: 1_000,
    });

    expect(errorStatus(error)).toBe(429);
    expect(openAIErrorBody(error)).toEqual({
      error: {
        message: 'minute limit exceeded',
        type: 'rate_limit_error',
        param: null,
        code: 'throttle',
      },
    });
  });

  test('preserves gateway rejection details in streaming SSE errors', () => {
    const dataLine = openAIErrorSSE(
      new GatewayRejectionError({
        kind: 'deny',
        reason: 'caller is not authorized',
      }),
    ).trim();
    const data = JSON.parse(dataLine.slice('data: '.length));

    expect(data).toEqual({
      error: {
        message: 'caller is not authorized',
        type: 'invalid_request_error',
        param: null,
        code: 'deny',
      },
    });
  });
});
