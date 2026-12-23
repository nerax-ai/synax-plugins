import { discoverModels } from '../../shared/discover-models';
import type { Provider, LanguageCapability, LanguageRequest, LanguageResponse, LanguageStreamPart } from '@synax-ai/sdk';
import type { OpenAIProviderConfig } from './types';
import { createHttpClient, streamRequest } from './client';
import { encodeRequest } from './request';
import { decodeResponse } from './response';
import { StreamDecoder } from './streaming';
import type { ProviderTransport } from '../../shared/provider-transport';

export class OpenAIChatProvider implements Provider {
  readonly id: string;
  readonly name: string;
  readonly protocols: Provider['protocols'] = {
    protocols: [{ id: 'openai.chat-completions', capability: 'language' }],
    passthrough: {
      'openai.chat-completions': { request: false, response: false },
    },
    declaration: {
      pluginId: '@synax-ai/provider-openai-chat',
      capabilities: ['language'],
      dataCategories: ['request_metadata', 'response_metadata', 'usage', 'timing'],
    },
  };
  private readonly config: OpenAIProviderConfig;
  private readonly transport: ProviderTransport;

  constructor(id: string, config: OpenAIProviderConfig, transport: ProviderTransport) {
    this.id = id;
    this.name = id;
    this.config = config;
    this.transport = transport;
  }

  get language(): LanguageCapability {
    const self = this;
    return {
      async generate(request: LanguageRequest): Promise<LanguageResponse> {
        const client = createHttpClient({
          transport: self.transport,
          headers: {
            'Authorization': `Bearer ${self.config.apiKey}`,
          },
        });

        const encoded = encodeRequest(request);
        encoded.stream = false;

        const response = await client<any>('/chat/completions', encoded, request.abortSignal);
        return decodeResponse(response);
      },

      async *stream(request: LanguageRequest): AsyncGenerator<LanguageStreamPart> {
        const clientConfig = {
          transport: self.transport,
          headers: {
            'Authorization': `Bearer ${self.config.apiKey}`,
          },
        };

        const encoded = encodeRequest(request);
        encoded.stream = true;
        encoded.stream_options = { include_usage: true };

        const decoder = new StreamDecoder();
        for await (const data of streamRequest(clientConfig, '/chat/completions', encoded, request.abortSignal)) {
          yield* decoder.decode(data);
        }
        yield* decoder.finish();
      },

      async models(signal?: AbortSignal) {
        return discoverModels(self.transport,self.config.apiKey,false,signal);
      },
    };
  }
}
