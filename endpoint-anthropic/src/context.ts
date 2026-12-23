import type { EndpointContext, GatewayInvocationOptions, LanguageRequest, ProtocolId } from '@synax-ai/sdk';

export function createInvocationOptions(
  ctx: EndpointContext,
  c: { req: { raw: { headers: Headers } } },
  protocol: ProtocolId,
  rawBody: unknown,
): GatewayInvocationOptions<LanguageRequest> {
  return {
    endpointProtocol: protocol,
    caller: ctx.caller?.(c),
    headers: Object.fromEntries(c.req.raw.headers.entries()),
    rawBody,
  };
}
