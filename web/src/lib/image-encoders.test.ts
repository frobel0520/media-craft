import { expect, it } from 'vitest';
import { findUnsupportedFormats, formatName } from './image-encoders';

it('reports formats the browser silently replaces with PNG', async () => {
  expect(await findUnsupportedFormats(async (type) => (type === 'image/webp' ? type : 'image/png'))).toEqual(['image/avif']);
  expect(await findUnsupportedFormats(async () => 'image/png')).toEqual(['image/webp', 'image/avif']);
  expect(await findUnsupportedFormats(async (type) => type)).toEqual([]);
});

it('treats a failed encode as unsupported', async () => {
  expect(await findUnsupportedFormats(async () => { throw new Error('no encoder'); })).toEqual(['image/webp', 'image/avif']);
});

it('names formats the way the menu does', () => {
  expect(['image/webp', 'image/avif', 'image/jpeg', 'image/x-icon'].map(formatName)).toEqual(['WebP', 'AVIF', 'JPEG', 'ICO']);
});
