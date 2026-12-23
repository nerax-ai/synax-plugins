import { describe, expect, test } from 'bun:test';
import { StreamDecoder } from '../src/streaming';

describe('OpenAI Responses streaming decode', () => {
  test('uses function call_id as the normalized tool call id', () => {
    const decoder = new StreamDecoder();
    const functionCall = {
      id: 'fc_mock_001',
      type: 'function_call',
      call_id: 'call_mock_001',
      name: 'get_weather',
      arguments: '',
      status: 'in_progress',
    } as const;

    const parts = [
      ...decoder.handle('response.output_item.added', {
        type: 'response.output_item.added',
        output_index: 0,
        item: functionCall,
      }),
      ...decoder.handle('response.function_call_arguments.delta', {
        type: 'response.function_call_arguments.delta',
        item_id: functionCall.id,
        output_index: 0,
        delta: '{"city"',
      }),
      ...decoder.handle('response.function_call_arguments.delta', {
        type: 'response.function_call_arguments.delta',
        item_id: functionCall.id,
        output_index: 0,
        delta: ':"Paris"}',
      }),
      ...decoder.handle('response.output_item.done', {
        type: 'response.output_item.done',
        output_index: 0,
        item: { ...functionCall, arguments: '{"city":"Paris"}', status: 'completed' },
      }),
    ];

    expect(parts).toEqual([
      { type: 'stream-start' },
      { type: 'tool-input-start', id: 'call_mock_001', toolName: 'get_weather' },
      { type: 'tool-input-delta', id: 'call_mock_001', delta: '{"city"' },
      { type: 'tool-input-delta', id: 'call_mock_001', delta: ':"Paris"}' },
      { type: 'tool-input-end', id: 'call_mock_001' },
    ]);
  });
});
