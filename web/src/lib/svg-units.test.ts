import { expect, it } from 'vitest';
import { readViewBox, toPixels } from './svg-units';

it.each([
  ['12', 12], ['-3.5px', -3.5], ['1in', 96], ['25.4mm', 96], ['2.54cm', 96], ['72pt', 96], ['6pc', 96], ['50%', 100], ['2em', 20], ['1rem', 16], ['.5e1', 5], ['', 7], ['auto', 7], ['3 px 4', 7], [null, 7],
])('reads %s', (text, pixels) => {
  expect(toPixels(text, 200, 7, 10)).toBeCloseTo(pixels, 6);
});

it('reads a usable view box only', () => {
  expect(readViewBox('0,0 , 20 10')).toEqual({ x: 0, y: 0, width: 20, height: 10 });
  for (const bad of [null, '', '0 0 20', '0 0 20 0', '0 0 -1 5', 'a b c d', '0 0 1 1 1']) expect(readViewBox(bad)).toBeNull();
});
