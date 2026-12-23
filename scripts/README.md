# Endpoint contract verification

Run `bun --no-env-file run openapi:extensions` to generate three artifacts:

- `.artifacts/openapi-openai.json` and `.artifacts/openapi-anthropic.json` derive local
  contracts from actual endpoint registration and TypeScript DTOs.
- `.artifacts/openapi-deployment.json` composes those contracts using explicit host mounts
  in `endpoint-deployment.ts`. It includes two independent model lists and three POST
  operations. Component names and references are isolated; collisions fail generation.

`/openai` and `/anthropic` are **verification deployment choices, not product defaults**.
The prefix precedes each endpoint's own `/v1` path. The generator only accepts explicit,
canonical, non-overlapping, non-root prefixes. It does not replace host validation or
promise support for other configurations. Artifacts record the configuration and its
hash, plugin, Synax and Nerax commits, host version and route source hashes.

## Runtime evidence

Run `bun --no-env-file run test:api-contract` for two complementary checks:

- `server-deployment.test.ts` uses public `createServer` with official endpoint setup
  and factories on one listening port. It verifies five operations, both model-list
  schemas, terminal SSE events for three protocols, built-in authorization policy
  403s for ordinary and streaming requests, and changed prefixes. Unmounted local
  paths return 404.
- `api-contract.test.ts` and `endpoint-http.test.ts` exercise an external policy
  through Synax and real endpoints on independent sockets. They verify rejection
  statuses, Retry-After and failures before and during streaming. The DTOs, statuses
  and headers follow the same deployment contract. These checks do not imply that
  `createServer` accepts arbitrary policy injection.

`test:pack` repeats public server verification after installing real tarballs into an
isolated consumer and reinstalling with a frozen lock. The consumer does not read
adjacent source trees. It imports endpoints from installed official packages and
registers them in a temporary registry. The original five plugins retain tests for
file installation, activation, invocation, removal and expired leases.

Source tests and the isolated consumer share a response schema validator. Ajv is a
test dependency of the temporary consumer, not a product dependency. The consumer
also checks each real models response against the other protocol's schema as a
negative control. Merely including a fixture or returning the same DTO for both
protocols cannot pass.

OpenAPI describes SSE as transport strings, not complete JSON schemas for every event.
Runtime tests verify event content and termination. Coverage is limited to these five
endpoint operations, not host management APIs.
