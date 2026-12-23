import { expect, test } from 'bun:test';
import { encodeMessages } from '../src/request';

test('multiple user text blocks preserve every block and its order on the OpenAI wire', () => {
  expect(encodeMessages([{ role: 'user', content: [
    { type: 'text', text: 'Original prompt' },
    { type: 'text', text: 'Hook context' },
  ] }])).toEqual([{ role: 'user', content: [
    { type: 'text', text: 'Original prompt' },
    { type: 'text', text: 'Hook context' },
  ] }]);
});

test('mixed image and text content retains text before and after the file', () => {
  expect(encodeMessages([{ role: 'user', content: [
    { type: 'text', text: 'Before' },
    { type: 'file', data: new URL('https://example.com/picture.png'), mediaType: 'image/png' },
    { type: 'text', text: 'After' },
  ] }])).toEqual([{ role: 'user', content: [
    { type: 'text', text: 'Before' },
    { type: 'image_url', image_url: { url: 'https://example.com/picture.png' } },
    { type: 'text', text: 'After' },
  ] }]);
});

test('a single text block keeps the existing plain-string request contract', () => {
  expect(encodeMessages([{ role: 'user', content: [{ type: 'text', text: 'Unchanged' }] }]))
    .toEqual([{ role: 'user', content: 'Unchanged' }]);
});
