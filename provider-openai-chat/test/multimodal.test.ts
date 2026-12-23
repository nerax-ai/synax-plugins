import { expect, test } from 'bun:test';
import { encodeMessages } from '../src/request';

test('mixed text/image user content preserves the text alongside the file', () => {
  expect(encodeMessages([{ role: 'user', content: [
    { type: 'text', text: 'look here' },
    { type: 'file', data: 'https://example.invalid/photo.png', mediaType: 'image/png' },
  ] }])).toEqual([{ role: 'user', content: [
    { type: 'text', text: 'look here' },
    { type: 'image_url', image_url: { url: 'https://example.invalid/photo.png' } },
  ] }]);
});
