// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { UnreadableImageError } from './decode-image';
import { isSvgFile, sizeSvg } from './rasterize-svg';

const svg = (attributes: string) => `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}><path d="M0 0h1v1z"/></svg>`;
const size = (source: string, scaleFor?: Parameters<typeof sizeSvg>[1]) => {
  const { width, height } = sizeSvg(source, scaleFor);
  return [width, height];
};

describe('sizeSvg', () => {
  it.each([
    ['width="40" height="20px"', [40, 20]],
    ['viewBox="0 0 24 12"', [24, 12]],
    ['width="100%" height="100%" viewBox="0,0,30,10"', [30, 10]],
    ['width="60" viewBox="0 0 24 12"', [60, 30]],
    ['width="100mm" height="50mm" viewBox="0 0 10 5"', [378, 189]],
    ['width="1in" height="72pt"', [96, 96]],
    ['', [300, 150]],
    ['viewBox="0 0 20000 10000"', [8192, 4096]],
  ])('reads the size from %s', (attributes, expected) => {
    expect(size(svg(attributes))).toEqual(expected);
  });

  it('enlarges small drawings without shrinking large ones or passing the limit', () => {
    const toWidth = (width: number) => (natural: { width: number }) => width / natural.width;
    expect(size(svg('viewBox="0 0 24 12"'), toWidth(512))).toEqual([512, 256]);
    expect(size(svg('width="800" height="600"'), toWidth(512))).toEqual([800, 600]);
    expect(size(svg('viewBox="0 0 10 20"'), toWidth(9000))).toEqual([4096, 8192]);
  });

  it('keeps the drawing area when the root has only a width and height', () => {
    const { svg: output } = sizeSvg(svg('width="40" height="20"'), () => 10);
    expect(output).toContain('viewBox="0 0 40 20"');
    expect(output).toContain('width="400"');
  });

  it.each(['<svg><path></svg>', '<html xmlns="http://www.w3.org/1999/xhtml"/>', ''])('refuses %j', (source) => {
    expect(() => sizeSvg(source)).toThrow(UnreadableImageError);
  });
});

it('recognizes SVG files by type or name', () => {
  expect(isSvgFile({ name: 'logo', type: 'image/svg+xml' })).toBe(true);
  expect(isSvgFile({ name: 'LOGO.SVG', type: '' })).toBe(true);
  expect(isSvgFile({ name: 'logo.png', type: 'image/png' })).toBe(false);
});
