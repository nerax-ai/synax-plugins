import {
  GatewayRejectionError,
  redactSecrets,
  type GatewayRejection,
} from '@synax-ai/sdk';
export { httpErrorStatus as anthropicErrorStatus } from '../../shared/endpoint-http';

export interface AnthropicErrorBody {
  type: 'error';
  error: {
    type: string;
    message: string;
  };
}

export function anthropicErrorBody(error: unknown): AnthropicErrorBody {
  return {
    type: 'error',
    error: {
      type: anthropicErrorType(error),
      message: anthropicErrorMessage(error),
    },
  };
}

export function anthropicErrorMessage(error: unknown): string {
  if (error instanceof GatewayRejectionError) return redactSecrets(error.rejection.reason);
  return 'Internal Server Error';
}

function anthropicErrorType(error: unknown): string {
  if (!(error instanceof GatewayRejectionError)) return 'api_error';
  return rejectionErrorType(error.rejection);
}

function rejectionErrorType(rejection: GatewayRejection): string {
  switch (rejection.kind) {
    case 'deny':
      return 'permission_error';
    case 'throttle':
    case 'quota_exceeded':
      return 'rate_limit_error';
    case 'capacity_exceeded':
      return 'api_error';
  }
}
