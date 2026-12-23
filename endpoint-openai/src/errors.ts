import { InvalidOutputFormat } from '../../shared/openai-format';
import {
  GatewayRejectionError,
  redactSecrets,
} from '@synax-ai/sdk';
export { httpErrorStatus as errorStatus } from '../../shared/endpoint-http';
import { httpErrorStatus as errorStatus } from '../../shared/endpoint-http';

export function errorMessage(error: unknown): string {
  if (error instanceof InvalidOutputFormat) return error.message;
  if (error instanceof GatewayRejectionError) return redactSecrets(error.rejection.reason);
  return 'Internal Server Error';
}

function errorType(error: unknown): string {
  if (error instanceof InvalidOutputFormat) return 'invalid_request_error';
  if (!(error instanceof GatewayRejectionError)) return 'api_error';
  switch (error.rejection.kind) {
    case 'deny':
      return 'invalid_request_error';
    case 'throttle':
    case 'quota_exceeded':
      return 'rate_limit_error';
    case 'capacity_exceeded':
      return 'api_error';
  }
}

function errorCode(error: unknown, status: number): string {
  return error instanceof GatewayRejectionError ? error.rejection.kind : String(status);
}

export function openAIErrorBody(error: unknown): { error: { message: string; type: string; param: null; code: string } } {
  const status = errorStatus(error);
  return {
    error: {
      message: errorMessage(error),
      type: errorType(error),
      param: null,
      code: errorCode(error, status),
    },
  };
}

export function openAIErrorSSE(error: unknown): string {
  return `data: ${JSON.stringify(openAIErrorBody(error))}\n\n`;
}
