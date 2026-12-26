# @synax-ai/endpoint-openai

Expose OpenAI-compatible HTTP routes from a Synax gateway.

```sh
npm install @synax-ai/endpoint-openai @synax-ai/sdk @nerax-ai/plugin
```

Register the plugin with the gateway, then set the endpoint reference (`use`) to `@synax-ai/endpoint-openai/openai`. Mount at `basePath: "/"` for `/v1/models` and `/v1/chat/completions`. The plugin already supplies `/v1`; this mount path is independent of the provider base URL. Configure model groups separately. This package does not select an upstream provider. See the shipped [manifest](./manifest.json) for configuration fields.

[Project guide](https://github.com/nerax-ai/synax-plugins#readme) · MIT
