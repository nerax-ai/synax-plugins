import { discoverModels } from '../../shared/discover-models';
import { InvalidModelStream } from '../../shared/stream-integrity';
import type { Provider, LanguageCapability, LanguageRequest, LanguageResponse, LanguageStreamPart } from '@synax-ai/sdk';
import type { OpenAIResponsesProviderConfig, OpenAIResponsesResponse } from './types';
import { createHttpClient, streamRequest, type HttpClientConfig } from './client';
import { encodeRequest } from './request';
import { decodeResponse } from './response';
import { StreamDecoder } from './streaming';
import type { ProviderTransport } from '../../shared/provider-transport';

export class OpenAIResponsesProvider implements Provider {
  readonly id: string;
  readonly name: string;
  readonly protocols: Provider['protocols'] = {
    protocols: [{ id: 'openai.responses', capability: 'language' }],
    passthrough: {
      'openai.responses': { request: false, response: false },
    },
    declaration: {
      pluginId: '@synax-ai/provider-openai-responses',
      capabilities: ['language'],
      dataCategories: ['request_metadata', 'response_metadata', 'usage', 'timing'],
    },
  };
  private readonly config: OpenAIResponsesProviderConfig;
  private readonly transport: ProviderTransport;

  constructor(id: string, config: OpenAIResponsesProviderConfig, transport: ProviderTransport) {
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

        const response = await client<OpenAIResponsesResponse>('/responses', encoded, request.abortSignal);
        return decodeResponse(response);
      },

      async *stream(request: LanguageRequest): AsyncGenerator<LanguageStreamPart> {
        const config: HttpClientConfig = {
          transport: self.transport,
          headers: {
            'Authorization': `Bearer ${self.config.apiKey}`,
          },
        };

        const encoded = encodeRequest(request);
        encoded.stream = true;

        const decoder = new StreamDecoder();
        let ended = false;
        for await (const { event, data } of streamRequest(config, '/responses', encoded, request.abortSignal)) {
          if (ended) throw new InvalidModelStream('Data after model stream end');
          ended = event === 'response.completed' || event === 'response.incomplete';
          yield* decoder.handle(event, data);
        }
        if (!ended) throw new InvalidModelStream('Missing model stream end');
      },

      async models(signal?: AbortSignal) {
        return discoverModels(self.transport,self.config.apiKey,false,signal);
      },
    };
  }
}
