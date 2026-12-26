import { expect, it } from 'vitest';
import { keySize, placeFront, visiblePart } from './video-key-plan';

const place = { edges: { left: 0, right: 0, top: 0, bottom: 0 }, scale: 100, x: 0, y: 0 };
const wide = { width: 1920, height: 1080 };

it('keeps the size of the video unless it is too large', () => {
  expect(keySize({ width: 1281, height: 721 }, 'auto')).toEqual({ width: 1282, height: 722 });
  expect(keySize({ width: 3840, height: 2160 }, 'auto')).toEqual(wide);
  expect(keySize(wide, 'portrait')).toEqual({ width: 1080, height: 1920 });
});

it('stands the person on the bottom edge, as tall as the picture', () => {
  expect(placeFront(wide, wide, place).whole).toEqual({ x: 0, y: 0, ...wide });
  // 橫式的影片放進直式的畫面，左右超出的部分會被切掉。
  const tall = placeFront(wide, { width: 1080, height: 1920 }, place).whole;
  expect([tall.x, tall.y, tall.width, tall.height].map(Math.round)).toEqual([-1167, 0, 3413, 1920]);
  const { whole } = placeFront(wide, wide, { ...place, scale: 50, x: 0.25, y: -0.1 });
  expect(whole).toEqual({ x: 1920 * 0.75 - 480, y: 1080 * 0.9 - 540, width: 960, height: 540 });
});

it('cuts the edges off without making the person larger', () => {
  const { whole, shown } = placeFront(wide, wide, { ...place, edges: { left: 10, right: 0, top: 20, bottom: 10 } });
  expect([whole.width, whole.height]).toEqual([1920, 1080]);
  expect([shown.width, shown.height].map(Math.round)).toEqual([1728, 756]);
  expect(shown.y + shown.height).toBeCloseTo(1080);
  expect(whole.x).toBeCloseTo(shown.x - 192);
});

it('works out only the part that can be seen', () => {
  expect(visiblePart({ x: -10.5, y: 20.4, width: 100, height: 50 }, { width: 80, height: 60 })).toEqual({ x: 0, y: 20, width: 80, height: 40 });
  expect(visiblePart({ x: 90, y: 0, width: 10, height: 10 }, { width: 80, height: 60 })).toBeNull();
});
