import { describe, expect, it } from 'vitest';
import { describeTarget, encodeToTarget } from './target-size';

/** 模擬編碼器：大小隨面積與品質增加，另有固定的檔頭。 */
function fakeEncoder(fullBytes: number, lossy = true) {
  const calls: Array<[number, number]> = [];
  return {
    calls,
    encode: async (scale: number, quality: number) => {
      calls.push([scale, quality]);
      return { size: Math.round(200 + fullBytes * scale * scale * (lossy ? quality * quality : 1)) };
    },
  };
}

const run = (fullBytes: number, targetBytes: number, lossy = true) => {
  const encoder = fakeEncoder(fullBytes, lossy);
  return encodeToTarget({ targetBytes, lossy, longestSide: 4000, encode: encoder.encode })
    .then((result) => ({ ...result, calls: encoder.calls.length }));
};

describe('encodeToTarget', () => {
  it('keeps the best quality when the picture already fits', async () => {
    expect(await run(100_000, 500_000)).toMatchObject({ scale: 1, quality: 0.92, reached: true, calls: 1 });
  });

  it('lowers the quality before touching the size, and gets close to the limit', async () => {
    const result = await run(1_000_000, 500_000);
    expect(result).toMatchObject({ scale: 1, reached: true });
    expect(result.output.size).toBeGreaterThan(450_000);
    expect(result.output.size).toBeLessThanOrEqual(500_000);
  });

  it('shrinks the picture when the lowest quality is still too large', async () => {
    const result = await run(8_000_000, 300_000);
    expect(result.reached).toBe(true);
    expect(result.scale).toBeLessThan(1);
    expect(result.quality).toBeGreaterThanOrEqual(0.5);
    expect(result.output.size).toBeGreaterThan(200_000);
    expect(result.calls).toBeLessThanOrEqual(12);
  });

  it('only shrinks lossless formats', async () => {
    const result = await run(4_000_000, 1_000_000, false);
    expect(result).toMatchObject({ reached: true, quality: 0.92 });
    expect(result.scale).toBeCloseTo(0.485, 2);
  });

  it('returns the smallest version when the limit is impossible', async () => {
    const result = await run(8_000_000, 100);
    expect(result.reached).toBe(false);
    expect(result.scale).toBeCloseTo(32 / 4000, 5);
  });
});

it.each([
  [{ reached: true, quality: 0.72, scale: 1 }, '品質 72%'],
  [{ reached: true, quality: 0.5, scale: 0.4 }, '品質 50%，尺寸縮為 40%'],
  [{ reached: true, quality: null, scale: 1 }, '符合上限'],
  [{ reached: false, quality: 0.5, scale: 0.01 }, '壓不到上限，這是最小的版本'],
])('describes %j', (outcome, text) => expect(describeTarget(outcome)).toBe(text));
