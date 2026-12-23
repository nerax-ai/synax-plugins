import type { EndpointConfig } from '@synax-ai/server';

// Explicit conformance deployment, NOT product defaults. Both official endpoints
// already own /v1 paths; the existing Server basePath adds a host prefix.
export const endpointDeployment = {
  endpoints: [
    { use: '@synax-ai/endpoint-openai/openai', basePath: '/openai' },
    { use: '@synax-ai/endpoint-anthropic/anthropic', basePath: '/anthropic' },
  ],
} satisfies { endpoints: EndpointConfig[] };
