# Shared provider and endpoint internals

This is shared repository source, not a separately published or installed plugin.

- `provider-transport.ts`: HTTP requests, stream reads, cancellation and transport cleanup.
- `transport-security.ts`: destination and proxy validation, DNS pinning and network boundaries.
- `provider-options.ts`: common API key, baseURL and proxy validation.
- `endpoint-http.ts`: HTTP error statuses, policy Retry-After and ownership of one SSE iterator.

Three providers share transport and options; two endpoints share endpoint HTTP handling.
Each plugin owns protocol encoding, stream event parsing and protocol-specific options.
This directory does not manage Nerax lifecycles, Synax instances, dispatch, retries or
a separate lease system.

Builds bundle shared runtime code into each plugin's `dist/index.js` and declarations
into `dist/types`. The public type entry remains `dist/index.d.ts`. Users install
only their plugin, not a shared package or this directory. This is source reuse,
not a runtime singleton across plugins. The host acquires and cleans up each
provider instance's transport.

`bun --no-env-file run test:pack` builds release packages, installs tarballs in an
isolated directory, removes that consumer's node_modules and reinstalls with a frozen
lock. It loads plugins by package name, obtains registry contributions, exercises
provider requests and endpoint HTTP rejections, then uninstalls and verifies that old
contributions expire. The consumer explicitly installs only the five original plugins
and Synax Core; peer and transitive declarations supply the rest. Local tarball
overrides pin tested versions, never source paths. The test checks published type
declarations but does not replace registry publication checks.

## HTTP behavior

- External policies return only the SDK `rejection` object. For 429/503, finite,
  nonnegative `retryAfterMs` becomes a Retry-After header in seconds rounded up.
  Zero becomes `0`; invalid or unsafe values are omitted. A 403 has no such header.
- Before SSE output starts, errors retain JSON HTTP statuses and retry headers.
  The endpoint returns 200 only after receiving encodable output. Once streaming,
  Chat sends an error and DONE, Responses sends response.failed, and Anthropic
  sends an error. Headers already sent do not change.
- All three routes use bounded pulls and cancellation cleanup. Only one output
  fragment is pending at a time. Host or client cancellation releases the iterator.
  SDK error parts are not silently dropped. Finish waits for upstream completion
  to prevent both success and failure terminals. Synax owns request, stream and
  attempt leases.
- Unknown exceptions produce generic errors. Endpoint logs exclude request bodies,
  headers and exception contents. A diagnostic logger failure cannot change an HTTP result.

## Contract evidence

`bun --no-env-file run openapi:extensions` derives `.artifacts/openapi-openai.json`
and `.artifacts/openapi-anthropic.json` from TypeScript types of real `app.get/post`,
`c.req.json<T>` and `c.json` expressions. There is no second route table or DTO.
Public DTOs typed as `any` fail generation; explicit `unknown` tool JSON fields remain
open. SSE is a text stream contract, not a full schema for every JSON event.

Artifacts include plugin source HEAD and file hashes plus Synax and Nerax input HEADs.
Dirty builds are for development only. Regenerate at the final commit for delivery.
`test:api-contract` uses real loopback sockets, current Synax and Ajv to check actual
requests, success and rejection JSON, statuses, retry headers and model lists against
real Hono route registrations. The contract describes supported shapes; it does not
add another request schema validator to the endpoint.
