import { expect, it } from 'vitest';
import { contrastRatio, luminance, rgbOf } from './color';

it('reads a hex colour', () => expect(rgbOf('#1a4FA0')).toEqual([26, 79, 160]));

it('measures lightness and contrast as WCAG does', () => {
  expect([luminance('#000000'), luminance('#ffffff')]).toEqual([0, 1]);
  expect(contrastRatio('#000000', '#ffffff')).toBe(21);
  expect(contrastRatio('#ffffff', '#767676')).toBeCloseTo(4.54, 2);
  expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
});
