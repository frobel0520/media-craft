import { expect, it } from 'vitest';
import { checkPhotoSize } from './photo-limits';

it('accepts the largest photo that common phones take', () => {
  for (const [width, height] of [[5712, 4284], [8064, 6048], [6120, 8160], [16_383, 3000]]) {
    expect(() => checkPhotoSize(width, height)).not.toThrow();
  }
});

it('says how large the picture is and what to do about it', () => {
  expect(() => checkPhotoSize(12_000, 9000)).toThrow('這張圖片是 12,000 × 9,000，最多 5,000 萬像素。請先用「調整圖片尺寸」縮小');
  expect(() => checkPhotoSize(20_000, 500)).toThrow('每邊最多 16,383 px');
});
