import { expect, it } from 'vitest';
import { pageImageName, pageImageScale } from './pdf-page-image';

it('turns the requested dpi into a scale', () => {
  // A4 = 595 × 842 pt。
  const { scale, reduced } = pageImageScale(595.28, 841.89, 150);
  expect([Math.round(595.28 * scale), Math.round(841.89 * scale), reduced]).toEqual([1240, 1754, false]);
});

it('shrinks pages that would exceed the pixel or side limit', () => {
  const poster = pageImageScale(2384, 3370, 300);
  expect(poster.reduced).toBe(true);
  expect(2384 * poster.scale * 3370 * poster.scale).toBeLessThanOrEqual(16_000_001);
  const banner = pageImageScale(100, 14_400, 72);
  expect(banner.reduced).toBe(true);
  expect(14_400 * banner.scale).toBeCloseTo(8192);
});

it('pads page numbers so files sort in page order', () => {
  expect(pageImageName('報告.PDF', 1, 120, 'image/png')).toBe('報告-p002.png');
  expect(pageImageName('one.pdf', 0, 1, 'image/jpeg')).toBe('one.jpg');
});
