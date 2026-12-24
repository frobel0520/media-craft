import { expect, it } from 'vitest';
import { batchSize, isArranged, isQuickToReverse, lengthScale, reverseBatches, soundPieces } from './video-arrange-plan';

it('covers every frame once, from the end', () => {
  for (const [from, to, size] of [[0, 10, 4], [1, 9, 4], [0, 4, 4], [0, 1, 30]] as const) {
    const order = reverseBatches(from, to, size).flatMap(([start, end]) => Array.from({ length: end - start }, (_, index) => end - 1 - index));
    expect(order).toEqual(Array.from({ length: to - from }, (_, index) => to - 1 - index));
  }
  expect(reverseBatches(1, 1, 4)).toEqual([]);
});

it('keeps fewer large frames in memory', () => {
  expect(batchSize(1920, 1080)).toBeGreaterThan(batchSize(3840, 2160));
  expect(batchSize(3840, 2160) * 3840 * 2160 * 4).toBeLessThanOrEqual(256 * 1024 * 1024);
  expect(batchSize(8000, 8000)).toBe(4);
  expect(batchSize(16, 16)).toBe(120);
});

it('reverses the source directly unless its key frames are too far apart', () => {
  expect(isQuickToReverse(30, 3840, 2160)).toBe(true);
  expect(isQuickToReverse(250, 1920, 1080)).toBe(true);
  expect(isQuickToReverse(600, 1920, 1080)).toBe(false);
  expect(isQuickToReverse(250, 3840, 2160)).toBe(false);
});

it('plays the sound as long as the picture', () => {
  const times = [1, 1.5, 2, 2.5];
  expect(soundPieces('forward', times, 3)).toEqual([{ from: 0, to: 2, backward: false }]);
  expect(soundPieces('backward', times, 3)).toEqual([{ from: 0, to: 2, backward: true }]);
  // 倒回來時不重複第一格與最後一格。
  expect(soundPieces('both', times, 3)).toEqual([{ from: 0, to: 2, backward: false }, { from: 0.5, to: 1.5, backward: true }]);
  expect(soundPieces('both', [0, 1], 2)).toEqual([{ from: 0, to: 2, backward: false }]);
});

it('knows when there is nothing to arrange and how long the output is', () => {
  expect(isArranged({ order: 'forward', times: 1 })).toBe(false);
  expect(isArranged({ order: 'forward', times: 2 })).toBe(true);
  expect(isArranged({ order: 'both', times: 1 })).toBe(true);
  expect(lengthScale({ order: 'both', times: 3 })).toBe(6);
  expect(lengthScale({ order: 'backward', times: 1 })).toBe(1);
});
