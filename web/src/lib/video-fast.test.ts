import { expect, it } from 'vitest';
import { wholeFrame } from './video-fast';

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
