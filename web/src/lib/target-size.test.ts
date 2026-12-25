import { describe, expect, it } from 'vitest';
import { describeTarget, encodeColorsToTarget, encodeToTarget } from './target-size';

/** 模擬編碼器：大小隨面積與品質增加，另有固定的檔頭。 */
function fakeEncoder(fullBytes: number) {
  const calls: Array<[number, number]> = [];
  return {
    calls,
    encode: async (scale: number, quality: number) => {
      calls.push([scale, quality]);
      return { size: Math.round(200 + fullBytes * scale * scale * quality * quality) };
    },
  };
}

const run = (fullBytes: number, targetBytes: number) => {
  const encoder = fakeEncoder(fullBytes);
  return encodeToTarget({ targetBytes, longestSide: 4000, encode: encoder.encode })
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

  it('returns the smallest version when the limit is impossible', async () => {
    const result = await run(8_000_000, 100);
    expect(result.reached).toBe(false);
    expect(result.scale).toBeCloseTo(32 / 4000, 5);
  });
});

describe('encodeColorsToTarget', () => {
  /** 顏色越少檔案越小；大小隨面積增加。 */
  const run = async (fullBytes: number, targetBytes: number, start?: number) => {
    const calls: Array<[number, number | null]> = [];
    const { output, scale, reached } = await encodeColorsToTarget({
      targetBytes, longestSide: 4000, start,
      encode: async (at, colors) => {
        calls.push([at, colors]);
        return { size: Math.round(100 + fullBytes * at * at * (colors === null ? 1 : 0.2 + colors / 1280)) };
      },
    });
    return { size: output.size, scale, reached, calls };
  };

  it('keeps every colour when the picture already fits', async () => {
    expect(await run(90_000, 100_000)).toMatchObject({ scale: 1, reached: true, calls: [[1, null]] });
  });

  it('reduces the colours only as far as needed before touching the size', async () => {
    expect(await run(1_000_000, 350_000)).toMatchObject({ scale: 1, reached: true, calls: [[1, null], [1, 256], [1, 128]] });
  });

  it('skips the steps that cannot help when the picture is far too large, and starts from a smaller size on request', async () => {
    expect((await run(9_000_000, 1_000_000)).calls.slice(0, 2)).toEqual([[1, null], [1, 64]]);
    expect((await run(1_000_000, 100_000, 0.5)).calls.slice(0, 2)).toEqual([[0.5, null], [0.5, 256]]);
  });

  it('shrinks the picture when 64 colours are still too large', async () => {
    const { size, scale, reached, calls } = await run(4_000_000, 300_000);
    expect(reached).toBe(true);
    expect(scale).toBeLessThan(1);
    expect(size).toBeGreaterThan(200_000);
    expect(calls.slice(4).every(([, colors]) => colors === 64)).toBe(true);
  });

  it('returns the smallest version when the limit is impossible', async () => {
    expect(await run(4_000_000, 50)).toMatchObject({ reached: false, scale: 32 / 4000 });
  });
});

it.each([
  [{ reached: true, quality: 0.72, colors: null, scale: 1 }, '品質 72%'],
  [{ reached: true, quality: 0.5, colors: null, scale: 0.4 }, '品質 50%，尺寸縮為 40%'],
  [{ reached: true, quality: null, colors: null, scale: 1 }, '符合上限'],
  [{ reached: true, quality: null, colors: 128, scale: 1 }, '減為 128 色'],
  [{ reached: true, quality: null, colors: 64, scale: 0.5 }, '減為 64 色，尺寸縮為 50%'],
  [{ reached: false, quality: 0.5, colors: null, scale: 0.01 }, '壓不到上限，這是最小的版本'],
])('describes %j', (outcome, text) => expect(describeTarget(outcome)).toBe(text));
