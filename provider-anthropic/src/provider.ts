import { discoverModels } from '../../shared/discover-models';
import { InvalidModelStream } from '../../shared/stream-integrity';
import type { Provider, LanguageCapability, LanguageRequest, LanguageResponse, LanguageStreamPart } from '@synax-ai/sdk';
import type { AnthropicProviderConfig, AnthropicMessagesResponse } from './types';
import { createHttpClient, streamRequest, type HttpClientConfig } from './client';
import { encodeRequest } from './request';
import { decodeResponse } from './response';
import { decodeBufferedResponse, StreamDecoder } from './streaming';
import type { ProviderTransport } from '../../shared/provider-transport';

export class AnthropicProvider implements Provider {
  readonly id: string;
  readonly name: string;
  readonly protocols: Provider['protocols'] = {
    protocols: [{ id: 'anthropic.messages', capability: 'language' }],
    passthrough: {
      'anthropic.messages': { request: false, response: false },
    },
    declaration: {
      pluginId: '@synax-ai/provider-anthropic',
      capabilities: ['language'],
      dataCategories: ['request_metadata', 'response_metadata', 'usage', 'timing'],
    },
  };
  private readonly config: AnthropicProviderConfig;
  private readonly transport: ProviderTransport;

  constructor(id: string, config: AnthropicProviderConfig, transport: ProviderTransport) {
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
            'x-api-key': self.config.apiKey,
            'anthropic-version': '2023-06-01',
          },
        });

        const encoded = encodeRequest(request);
        encoded.stream = false;

        const response = await client<AnthropicMessagesResponse>('/v1/messages', encoded, request.abortSignal);
        return decodeResponse(response);
      },

      async *stream(request: LanguageRequest): AsyncGenerator<LanguageStreamPart> {
        const config: HttpClientConfig = {
          transport: self.transport,
          headers: {
            'x-api-key': self.config.apiKey,
            'anthropic-version': '2023-06-01',
          },
        };

        const encoded = encodeRequest(request);
        if (self.config.streaming === false) {
          encoded.stream = false;
          const response = await createHttpClient(config)<AnthropicMessagesResponse>(
            '/v1/messages',
            encoded,
            request.abortSignal,
          );
          yield* decodeBufferedResponse(response);
          return;
        }
        encoded.stream = true;

        const decoder = new StreamDecoder();
        let ended = false;
        let finish: LanguageStreamPart | undefined;
        for await (const { data } of streamRequest(config, '/v1/messages', encoded, request.abortSignal)) {
          if (ended) throw new InvalidModelStream('Data after model stream end');
          ended = (data as { type: string }).type === 'message_stop';
          for (const part of decoder.handle(data as Parameters<StreamDecoder['handle']>[0])) {
            if (part.type === 'finish') finish = part;
            else yield part;
          }
        }
        if (!ended || !finish) throw new InvalidModelStream('Missing model stream end');
        yield finish;
      },

      async models(signal?: AbortSignal) {
        return discoverModels(self.transport,self.config.apiKey,true,signal);
      },
    };
  }
}
