import { expect, it } from 'vitest';
import { contrastRatio, formatColor, hexOf, luminance, rgbOf } from './color';

it('reads a hex colour', () => expect(rgbOf('#1a4FA0')).toEqual([26, 79, 160]));

it('measures lightness and contrast as WCAG does', () => {
  expect([luminance('#000000'), luminance('#ffffff')]).toEqual([0, 1]);
  expect(contrastRatio('#000000', '#ffffff')).toBe(21);
  expect(contrastRatio('#ffffff', '#767676')).toBeCloseTo(4.54, 2);
  expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
});

it.each([
  [[0, 0, 0], '#000000', 'hsl(0, 0%, 0%)'],
  [[255, 255, 255], '#FFFFFF', 'hsl(0, 0%, 100%)'],
  [[128, 128, 128], '#808080', 'hsl(0, 0%, 50%)'],
  [[255, 0, 0], '#FF0000', 'hsl(0, 100%, 50%)'],
  [[26, 79, 160], '#1A4FA0', 'hsl(216, 72%, 36%)'],
  [[0, 128, 64], '#008040', 'hsl(150, 100%, 25%)'],
  [[255, 0, 1], '#FF0001', 'hsl(0, 100%, 50%)'],
] as const)('writes %j as %s', (rgb, hex, hsl) => {
  expect(hexOf(rgb)).toBe(hex);
  expect(formatColor(rgb, 'hex')).toBe(hex);
  expect(formatColor(rgb, 'rgb')).toBe(`rgb(${rgb.join(', ')})`);
  expect(formatColor(rgb, 'hsl')).toBe(hsl);
});
