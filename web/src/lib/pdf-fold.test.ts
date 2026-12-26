import { describe, expect, it } from 'vitest';
import { findFold, foldablePages, usualFold } from './pdf-fold';

const [WIDTH, HEIGHT] = [400, 280];
/** 兩邊各有幾行字的書頁；`fold` 是中縫的位置，`shadow` 是影子多深。 */
function spread({ fold, shadow = 0, right = true, noise = 0 }: { fold: number; shadow?: number; right?: boolean; noise?: number }) {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  const middle = fold * WIDTH;
  let seed = 1;
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const side = x < middle ? x > 24 && x < middle - 20 : right && x > middle + 20 && x < WIDTH - 24;
      const ink = side && y > 30 && y < 250 && y % 10 < 5 && x % 6 < 4;
      seed = (seed * 16807) % 2147483647;
      const level = (ink ? 40 : 240) * (1 - shadow * Math.exp(-(((x - middle) / 6) ** 2))) + (seed / 2147483647 - 0.5) * noise;
      data.set([level, level, level, 255], (y * WIDTH + x) * 4);
    }
  }
  return { data, width: WIDTH, height: HEIGHT };
}
/** 直橫對調。 */
function turned({ data, width, height }: ReturnType<typeof spread>) {
  const made = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) made.set(data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4), (x * height + y) * 4);
  return { data: made, width: height, height: width };
}

describe('findFold', () => {
  it.each([
    ['a clean gap', { fold: 0.5 }], ['a gap off the middle', { fold: 0.44 }], ['a shadow', { fold: 0.54, shadow: 0.4 }],
    ['a shadow on a noisy scan', { fold: 0.47, shadow: 0.3, noise: 24 }], ['a shadow beside an empty page', { fold: 0.53, shadow: 0.3, right: false, noise: 12 }],
  ])('finds %s', (_, page) => {
    expect(Math.abs(findFold(spread(page), 'across')! - page.fold)).toBeLessThan(0.012);
    expect(Math.abs(findFold(turned(spread(page)), 'down')! - page.fold)).toBeLessThan(0.012);
  });

  it('cuts in the middle when one side is empty and there is no shadow', () => {
    expect(findFold(spread({ fold: 0.5, right: false }), 'across')).toBe(0.5);
  });

  it('gives up on empty pages and on text that runs across', () => {
    const page = spread({ fold: 0.5 });
    expect(findFold({ ...page, data: new Uint8ClampedArray(page.data.length).fill(250) }, 'across')).toBeNull();
    const across = spread({ fold: 0.02 });
    expect(findFold(across, 'across')).toBeNull();
  });
});

it('splits the wide pages and leaves an upright cover alone', () => {
  const [cover, page] = [{ width: 200, height: 300 }, { width: 400, height: 300 }];
  expect(foldablePages([cover, page, page, cover], 'across')).toEqual([1, 2]);
  expect(foldablePages([cover, page, page, cover], 'down')).toEqual([0, 3]);
  expect(foldablePages([cover, cover], 'across')).toEqual([0, 1]);
});

it('uses the usual place for pages where nothing was found', () => {
  expect(usualFold([null, 0.48, 0.5, 0.6])).toBe(0.5);
  expect(usualFold([null])).toBe(0.5);
});
