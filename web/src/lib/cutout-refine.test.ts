import { describe, expect, it } from 'vitest';
import { boxMean, refineCutout } from './cutout-refine';

it('averages only the neighbours that exist', () => {
  expect([...boxMean(Float32Array.of(0, 3, 6, 9, 12), 5, 1, 1)]).toEqual([1.5, 3, 6, 9, 10.5]);
  expect([...boxMean(Float32Array.of(1, 2, 3, 4), 2, 2, 5)]).toEqual([2.5, 2.5, 2.5, 2.5]);
});

describe('refineCutout', () => {
  const SIDE = 240;
  const COARSE = 60;
  const RADIUS = 70;
  const BACK = [60, 150, 80];
  const HAIR = [40, 28, 22];
  const distance = (x: number, y: number, side: number) => Math.hypot((x + 0.5) / side - 0.5, (y + 0.5) / side - 0.5) * SIDE;

  /** 綠色背景上的深色圓；遮罩只有 60 × 60，邊緣糊了約 10 px。 */
  function photograph() {
    const data = new Uint8ClampedArray(SIDE * SIDE * 4);
    for (let y = 0; y < SIDE; y++) {
      for (let x = 0; x < SIDE; x++) {
        // 邊界有一個像素寬的混色，和真的照片一樣。
        const share = Math.max(0, Math.min(1, RADIUS - distance(x, y, SIDE) + 0.5));
        for (let channel = 0; channel < 3; channel++) data[(y * SIDE + x) * 4 + channel] = share * HAIR[channel] + (1 - share) * BACK[channel];
        data[(y * SIDE + x) * 4 + 3] = 255;
      }
    }
    const coarse = Uint8ClampedArray.from({ length: COARSE * COARSE }, (_, index) =>
      255 * (0.5 + (RADIUS - distance(index % COARSE, Math.floor(index / COARSE), COARSE)) / 10));
    return { photo: { data, width: SIDE, height: SIDE }, coarse };
  }

  it('sharpens the edge to follow the photo', () => {
    const { photo, coarse } = photograph();
    const alpha = refineCutout(photo, coarse, COARSE);
    const at = (fromCentre: number) => alpha[120 * SIDE + 120 + fromCentre];
    expect(at(0)).toBe(255);
    expect(at(RADIUS - 4)).toBeGreaterThan(240);
    expect(at(RADIUS + 4)).toBeLessThan(40);
    expect(at(RADIUS + 25)).toBe(0);
  });

  it('takes the old background colour out of the edge, and nothing else', () => {
    const { photo, coarse } = photograph();
    const before = photo.data.slice();
    const alpha = refineCutout(photo, coarse, COARSE);
    let edge = 0;
    for (let pixel = 0; pixel < alpha.length; pixel++) {
      const colour = [...photo.data.subarray(pixel * 4, pixel * 4 + 4)];
      if (alpha[pixel] === 0 || alpha[pixel] === 255) expect(colour).toEqual([...before.subarray(pixel * 4, pixel * 4 + 4)]);
      else if (alpha[pixel] > 100 && before[pixel * 4 + 1] - before[pixel * 4] > 30) {
        edge++;
        // 原本混到背景的地方，綠色比紅色高 30 以上。
        expect(colour[1] - colour[0]).toBeLessThan(20);
      }
    }
    expect(edge).toBeGreaterThan(50);
  });

  it('handles very small photos', () => {
    const photo = { data: new Uint8ClampedArray(3 * 2 * 4).fill(200), width: 3, height: 2 };
    expect(refineCutout(photo, Uint8ClampedArray.of(255, 255, 255, 255), 2)).toEqual(new Uint8ClampedArray(6).fill(255));
  });
});
