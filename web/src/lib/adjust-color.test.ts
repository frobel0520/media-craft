import { describe, expect, it } from 'vitest';
import { adjustCanvas, adjustPixels, COLOR_PRESETS, describeAdjustment, editCanvas, NO_ADJUSTMENT, toneCurve } from './adjust-color';

const adjusted = (pixel: number[], change: Partial<typeof NO_ADJUSTMENT>) => {
  const data = new Uint8ClampedArray(pixel);
  adjustPixels(data, { ...NO_ADJUSTMENT, ...change });
  return [...data];
};

describe('tone curve', () => {
  it('leaves every value alone when nothing is set', () => {
    expect([...toneCurve(NO_ADJUSTMENT)].map(Math.round)).toEqual(Array.from({ length: 256 }, (_, value) => value));
  });

  it('brightens the middle but keeps black and white', () => {
    for (const brightness of [-100, -40, 40, 100]) {
      const curve = toneCurve({ ...NO_ADJUSTMENT, brightness });
      expect([curve[0], curve[255]]).toEqual([0, 255]);
      expect(Math.sign(curve[128] - 128)).toBe(Math.sign(brightness));
      expect(curve.every((value, at) => at === 0 || value > curve[at - 1])).toBe(true);
    }
  });

  it('spreads values away from the middle, or pulls them in', () => {
    const at = (contrast: number, value: number) => Math.round(toneCurve({ ...NO_ADJUSTMENT, contrast })[value]);
    expect([at(100, 64), at(100, 192), at(100, 255)]).toEqual([1, 255, 255]);
    expect([at(-100, 0), at(-100, 255)]).toEqual([64, 191]);
  });
});

it('turns colours grey the way eyes see them, and keeps transparency', () => {
  expect(adjusted([0, 255, 0, 80], { saturation: -100 })).toEqual([182, 182, 182, 80]);
  expect(adjusted([0, 0, 255, 255], { saturation: -100 })).toEqual([18, 18, 18, 255]);
  expect(adjusted([120, 120, 120, 255], { saturation: 100 })).toEqual([120, 120, 120, 255]);
  const [red, green] = adjusted([160, 100, 100, 255], { saturation: 50 });
  expect(red - green).toBe(90);
});

it('warms or cools the picture, and gives a black and white one a tint', () => {
  const [red, green, blue] = adjusted([120, 120, 120, 255], { warmth: 50 });
  expect(red > 128 && green > 112 && green < 124 && blue < 108).toBe(true);
  expect(Math.round(0.2126 * red + 0.7152 * green + 0.0722 * blue)).toBe(120);
  const cold = adjusted([120, 120, 120, 255], { warmth: -50 });
  expect(cold[2]! > cold[1]! && cold[1]! > cold[0]!).toBe(true);
  const [old, , faded] = adjusted([0, 200, 0, 255], { saturation: -100, warmth: 60 });
  expect(old! - faded!).toBeGreaterThan(30);
});

it('covers a large canvas in strips, and skips one with nothing to change', () => {
  const strips: number[][] = [];
  const ctx = {
    canvas: { width: 5000, height: 1000 },
    getImageData: (_: number, top: number, width: number, height: number) => {
      strips.push([top, height]);
      return { data: new Uint8ClampedArray(4), width };
    },
    putImageData() {},
  } as unknown as CanvasRenderingContext2D;
  adjustCanvas(ctx, NO_ADJUSTMENT);
  expect(strips).toEqual([]);
  adjustCanvas(ctx, { ...NO_ADJUSTMENT, contrast: 5 });
  expect(strips).toEqual([[0, 400], [400, 400], [800, 200]]);
});

it('shows rows of the strips around it before they were changed, and writes back only its own', () => {
  // 一列一個像素；每段 2,000,000 列，上下多看 2 列。
  const height = 4_500_000;
  const picture = new Uint8ClampedArray(height * 4).map((_, at) => (at >> 2) % 251);
  const original = picture.slice();
  const ctx = {
    canvas: { width: 1, height },
    getImageData: (_: number, top: number, width: number, rows: number) => ({ data: picture.slice(top * 4, (top + rows) * 4), width, height: rows }),
    putImageData: ({ data }: ImageData, _: number, top: number, __: number, skip: number, ___: number, rows: number) =>
      picture.set(data.subarray(skip * 4, (skip + rows) * 4), (top + skip) * 4),
  } as unknown as CanvasRenderingContext2D;
  const tops: number[] = [];
  let seen = 0;
  editCanvas(ctx, 2, ({ data, height: rows }, top) => {
    tops.push(top);
    if (rows * 4 === data.length && data.every((value, at) => value === original[top * 4 + at])) seen++;
    data.fill(255);
  });
  expect([tops, seen]).toEqual([[0, 1_999_998, 3_999_998], 3]);
  expect(picture.every((value) => value === 255)).toBe(true);
});

it('says what will change', () => {
  expect(COLOR_PRESETS.map(describeAdjustment)).toEqual(['原色', '亮度 +5 · 對比 +15 · 飽和度 +25', '亮度 +8 · 對比 −15 · 飽和度 −10',
    '亮度 +3 · 對比 +5 · 飽和度 +5 · 偏暖 20', '亮度 +3 · 對比 +5 · 偏冷 20', '亮度 +8 · 對比 −15 · 飽和度 −35 · 偏暖 25', '對比 +10 · 黑白']);
});
