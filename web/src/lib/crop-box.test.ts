import { describe, expect, it } from 'vitest';
import { fromSelection, isWholeImage, largestBox, moveBox, presetRatio, reshapeBox, resizeBox, roundBox, toSelection, wholeFrame } from './crop-box';

const image = { width: 400, height: 300 };
const box = { x: 100, y: 50, width: 200, height: 100 };

describe('resizeBox', () => {
  it.each([
    ['右下角', { dx: 1, dy: 1 }, 350, 250, { x: 100, y: 50, width: 250, height: 200 }],
    ['左上角', { dx: -1, dy: -1 }, 60, 20, { x: 60, y: 20, width: 240, height: 130 }],
    ['上緣不改左右', { dx: 0, dy: -1 }, 999, 10, { x: 100, y: 10, width: 200, height: 140 }],
    ['超出圖片時停在邊界', { dx: 1, dy: 1 }, 900, 900, { x: 100, y: 50, width: 300, height: 250 }],
    ['拖過對面時保留最小範圍', { dx: -1, dy: -1 }, 390, 290, { x: 284, y: 134, width: 16, height: 16 }],
  ] as const)('%s', (_, handle, x, y, expected) => {
    expect(resizeBox(box, handle, x, y, image, null)).toEqual(expected);
  });

  it('keeps the ratio and the opposite corner, and never leaves the picture', () => {
    for (const dx of [-1, 1] as const) for (const dy of [-1, 1] as const) for (const ratio of [0.5, 1, 1.78, 4]) {
      const start = reshapeBox(box, ratio, image);
      for (const [x, y] of [[-50, -50], [450, 350], [200, 100], [10, 290]]) {
        const next = resizeBox(start, { dx, dy }, x, y, image, ratio);
        expect(next.width / next.height).toBeCloseTo(ratio, 6);
        expect(dx < 0 ? next.x + next.width : next.x).toBeCloseTo(dx < 0 ? start.x + start.width : start.x, 6);
        expect(dy < 0 ? next.y + next.height : next.y).toBeCloseTo(dy < 0 ? start.y + start.height : start.y, 6);
        expect(Math.min(next.x, next.y)).toBeGreaterThanOrEqual(-1e-6);
        expect(next.x + next.width).toBeLessThanOrEqual(image.width + 1e-6);
        expect(next.y + next.height).toBeLessThanOrEqual(image.height + 1e-6);
        expect(Math.min(next.width, next.height)).toBeGreaterThanOrEqual(16 - 1e-6);
      }
    }
  });
});

it('changes the ratio around the same centre and keeps the box inside the picture', () => {
  const square = reshapeBox(box, 1, image);
  expect(square.width).toBeCloseTo(square.height, 6);
  expect(square.x + square.width / 2).toBeCloseTo(200, 6);
  expect(largestBox(16 / 9, image)).toEqual({ x: 0, y: 37.5, width: 400, height: 225 });
  expect(moveBox(box, -30, 900, image)).toEqual({ ...box, x: 0, y: 200 });
});

it('restores a stored selection and treats the whole picture as no crop', () => {
  expect(roundBox(fromSelection(toSelection(box, image, 'free'), image), image)).toEqual(box);
  const whole = { x: 0, y: 0, ...image };
  expect(isWholeImage(whole, image, 'free')).toBe(true);
  expect(isWholeImage(whole, image, 'id-2in')).toBe(false);
  expect(presetRatio('source', image)).toBeCloseTo(4 / 3, 6);
  expect(presetRatio('free', image)).toBeNull();
});

it('handles pictures smaller than the usual minimum', () => {
  const tiny = { width: 3, height: 2 };
  expect(resizeBox({ x: 0, y: 0, ...tiny }, { dx: 1, dy: 1 }, 1, 1, tiny, null)).toEqual({ x: 0, y: 0, width: 2, height: 2 });
  expect(roundBox({ x: 2.9, y: 1.9, width: 0.1, height: 0.1 }, tiny)).toEqual({ x: 2, y: 1, width: 1, height: 1 });
});

it('places the whole frame so that the kept part fills the output', () => {
  // 1280 × 720 的中間 406 × 720，尺寸不變。
  expect(wholeFrame({ width: 1280, height: 720 }, { x: 437, y: 0, width: 406, height: 720 }, { width: 406, height: 720 }))
    .toEqual({ x: -437, y: 0, width: 1280, height: 720 });
  // 縮成一半。
  expect(wholeFrame({ width: 1920, height: 1080 }, { x: 480, y: 270, width: 960, height: 540 }, { width: 480, height: 270 }))
    .toEqual({ x: -240, y: -135, width: 960, height: 540 });
  // 沒有裁切：整格填滿輸出，字幕才會蓋在正確的位置。
  expect(wholeFrame({ width: 1920, height: 1080 }, null, { width: 1280, height: 720 })).toEqual({ x: 0, y: 0, width: 1280, height: 720 });
});
