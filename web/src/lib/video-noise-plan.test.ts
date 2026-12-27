import { expect, it } from 'vitest';
import { splitBands } from './video-noise-plan';

it('splits a picture into bands that touch, each seeing a little of its neighbours', () => {
  expect(splitBands(1080, 3)).toEqual([
    { top: 0, bottom: 352, from: 0, to: 384 },
    { top: 352, bottom: 720, from: 320, to: 752 },
    { top: 720, bottom: 1080, from: 688, to: 1080 },
  ]);
});

it('uses fewer bands for a small picture, and never none', () => {
  expect(splitBands(360, 4)).toHaveLength(2);
  expect(splitBands(144, 4)).toEqual([{ top: 0, bottom: 144, from: 0, to: 144 }]);
  expect(splitBands(16, 1)).toEqual([{ top: 0, bottom: 16, from: 0, to: 16 }]);
  for (const height of [322, 486, 998, 2160]) {
    const bands = splitBands(height, 4);
    expect(bands[0]!.top).toBe(0);
    expect(bands.at(-1)!.bottom).toBe(height);
    bands.forEach(({ top, from, to }, index) => {
      if (index) expect(top).toBe(bands[index - 1]!.bottom);
      // 核心只收偶數的高度。
      expect((to - from) % 2).toBe(0);
    });
  }
});
