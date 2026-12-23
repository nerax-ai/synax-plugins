export const retainedPackages = [
  'endpoint-anthropic',
  'endpoint-openai',
  'provider-anthropic',
  'provider-openai-chat',
  'provider-openai-responses',
  'provider-systemone',
] as const;

export const providerPackages = retainedPackages.filter((name) => name.startsWith('provider-'));
export const endpointPackages = retainedPackages.filter((name) => name.startsWith('endpoint-'));
