# @synax-ai/endpoint-anthropic

Expose an Anthropic-compatible Messages endpoint from a Synax gateway.

```sh
npm install @synax-ai/endpoint-anthropic @synax-ai/sdk @nerax-ai/plugin
```

Register the plugin with the gateway, then set the endpoint reference (`use`) to `@synax-ai/endpoint-anthropic/anthropic`. Mount the endpoint on a Synax server and configure the model groups separately. This package does not select an upstream provider. See the shipped [manifest](./manifest.json) for configuration fields.

[Project guide](https://github.com/nerax-ai/synax-plugins#readme) · MIT
