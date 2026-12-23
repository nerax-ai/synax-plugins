# Optional external decision services

Install this package only on hosts that need decisions. Grant network access and select
`@synax-ai/provider-systemone/systemone`. Use compatible SDK and Core builds with
`synax.decision` support. See `docs/platform-hosting.md` in Synax for group configuration,
timeouts and fallback rules. Never put unauthorized input, secrets or history in state.

The plugin sends a non-streaming POST only to the configured endpoint:

- Jev: `https://api.typesafe.ai/v1/systemone`
- Laya: `/v1/systemone` on the external service
- OpenRouter: `https://openrouter.ai/api/v1/decisions`

Resolve credentials only through the host's `apiKey` SecretRef. Pin `responseModel` if
required by the deployment. Use controlled HTTPS and keep anonymous Laya off the public
Internet. Enable both `allowLoopbackEgress` and `allowLoopbackHTTP` only for credential-free
loopback tests. Do not rely on proxy rewriting; unsupported proxy settings are rejected.

From the plugin repository root, `bun --no-env-file test test/systemone.test.ts` uses
mock endpoints only. For live Jev verification, first obtain approval for a paid call.
Supply `JEV_MODEL` (the exact model ID) and `JEV_API_KEY` through the host's private
process environment, then run `bun --no-env-file scripts/live-systemone.ts --allow-paid-jev`.
The check sends one fixed fruit classification question in English. It logs neither
credentials nor the response body and does not evaluate accuracy.
