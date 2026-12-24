import { expect, it } from 'vitest';
import { gifImageName } from './gif-frames';

it('numbers the images so that they sort in playing order', () => {
  expect(gifImageName('cat', 0, 12, 'image/png')).toBe('cat-01.png');
  expect(gifImageName('cat', 11, 12, 'image/jpeg')).toBe('cat-12.jpg');
  expect(gifImageName('cat', 9, 120, 'image/png')).toBe('cat-010.png');
  expect(gifImageName('cat', 0, 1, 'image/png')).toBe('cat.png');
  expect(gifImageName('', 0, 2, 'image/png')).toBe('gif-1.png');
});
