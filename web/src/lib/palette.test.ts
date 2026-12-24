import { expect, it } from 'vitest';
import type { Rgb } from './color';
import { findPalette } from './palette';

/** 每種顏色各有幾個像素。 */
const image = (...parts: Array<[Rgb, number, number?]>) => new Uint8ClampedArray(
  parts.flatMap(([rgb, count, alpha = 255]) => Array.from({ length: count }, () => [...rgb, alpha]).flat()),
);
const codes = (data: Uint8ClampedArray) => findPalette(data).map(({ rgb }) => rgb);

it('gives the exact colours of flat artwork, most common first', () => {
  const data = image([[255, 255, 255], 700], [[26, 79, 160], 200], [[255, 204, 0], 80], [[230, 60, 60], 20]);
  expect(codes(data)).toEqual([[255, 255, 255], [26, 79, 160], [255, 204, 0], [230, 60, 60]]);
  expect(findPalette(data).map(({ share }) => share)).toEqual([0.7, 0.2, 0.08, 0.02]);
});

it('leaves out the blended pixels along the edges', () => {
  const blended = Array.from({ length: 9 }, (_, step): [Rgb, number] => [[255 - step * 25, 255 - step * 20, 255 - step * 10], 1]);
  expect(codes(image([[255, 255, 255], 6000], [[26, 79, 160], 4000], ...blended))).toEqual([[255, 255, 255], [26, 79, 160]]);
});

it('joins shades that look the same', () => {
  const shades = Array.from({ length: 20 }, (_, step): [Rgb, number] => [[200 + (step % 5), 40 + (step % 4), 40], 50]);
  const found = findPalette(image(...shades));
  expect(found).toHaveLength(1);
  expect(found[0].share).toBe(1);
});

it('ignores transparent pixels', () => {
  expect(codes(image([[0, 0, 0], 500, 0], [[12, 200, 90], 10]))).toEqual([[12, 200, 90]]);
  expect(findPalette(image([[0, 0, 0], 50, 0]))).toEqual([]);
});

it('never lists more than eight', () => {
  const many = Array.from({ length: 64 }, (_, index): [Rgb, number] => [[(index % 4) * 85, (Math.floor(index / 4) % 4) * 85, Math.floor(index / 16) * 85], 10]);
  const found = findPalette(image(...many));
  expect(found.length).toBeGreaterThan(4);
  expect(found.length).toBeLessThanOrEqual(8);
  expect(found.reduce((sum, { share }) => sum + share, 0)).toBeCloseTo(1);
});
