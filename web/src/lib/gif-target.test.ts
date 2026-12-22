import { describe, expect, it } from 'vitest';
import { compressToTarget, type GifSettings } from './gif-target';

/** 模擬壓縮：大小與面積成正比，顏色越少、容許誤差越大就越小。 */
function fakeCompressor(fullSize: number, sourceWidth: number, exponent = 2) {
  const tried: GifSettings[] = [];
  const compress = (settings: GifSettings) => {
    tried.push(settings);
    const scale = (settings.maxWidth === 0 ? 1 : settings.maxWidth / sourceWidth) ** exponent;
    const quality = Math.log2(settings.colors) / 8 / (1 + settings.tolerance / 20);
    return { byteLength: Math.round(fullSize * scale * quality) };
  };
  return { compress, tried };
}

describe('compressToTarget', () => {
  it('stops at the best quality when it already fits', () => {
    const { compress, tried } = fakeCompressor(900, 400);
    const result = compressToTarget(1000, 400, 2, compress);
    expect(tried).toEqual([{ colors: 256, tolerance: 0, maxWidth: 0, frameStep: 2 }]);
    expect(result.reached).toBe(true);
  });

  it('lowers quality before touching the size and picks the best quality that fits', () => {
    const { compress } = fakeCompressor(1000, 400);
    const result = compressToTarget(700, 400, 1, compress);
    expect(result).toMatchObject({ reached: true, settings: { colors: 128, maxWidth: 0 } });
  });

  it.each([1.6, 2, 2.4])('shrinks to land just under the target (size grows with width^%s)', (exponent) => {
    const { compress, tried } = fakeCompressor(8_000_000, 800, exponent);
    const result = compressToTarget(1_000_000, 800, 1, compress);
    expect(result.reached).toBe(true);
    expect(result.output.byteLength).toBeLessThanOrEqual(1_000_000);
    expect(result.output.byteLength).toBeGreaterThan(800_000);
    expect(tried.length).toBeLessThanOrEqual(8);
  });

  it('returns the smallest version when the target is impossible', () => {
    const { compress, tried } = fakeCompressor(50_000_000, 600);
    const result = compressToTarget(1024, 600, 1, compress);
    expect(result.reached).toBe(false);
    expect(result.settings.maxWidth).toBe(32);
    expect(tried.length).toBeLessThanOrEqual(8);
  });
});
