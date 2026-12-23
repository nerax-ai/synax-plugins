# Synax Plugins

Protocol adapters for the Synax gateway. The endpoint packages expose OpenAI and Anthropic interfaces. Provider packages connect to Anthropic, OpenAI Chat, OpenAI Responses, or the optional System One decision service. Install only the adapters you need. A provider connects to an existing upstream; it does not start a model server.

## Build from GitHub

Use Bun 1.3.14. Start in an empty directory. Keep the repositories next to each other: local workspace references use these directory names. This builds from source without installing private registry packages.

~~~sh
git clone https://github.com/nerax-ai/nerax.git
git clone https://github.com/nerax-ai/synax.git
git clone https://github.com/nerax-ai/synax-plugins.git
(cd nerax && bun install --frozen-lockfile && bun run build)
(cd synax && bun install --frozen-lockfile && bun run build)
(cd synax-plugins && bun install --frozen-lockfile && bun run build)
cd synax-plugins
bun run test
~~~

## License and reporting

[MIT](LICENSE) for original code. See [third-party notices](THIRD_PARTY.md), [contributing](CONTRIBUTING.md) and [security reporting](SECURITY.md).
