import { describe, expect, it } from 'vitest';
import { alphaMask, prepareInput } from './cutout';

describe('background removal', () => {
  it('normalizes RGB in separate planes without using the alpha channel as peak', () => {
    const input = prepareInput(new Uint8ClampedArray([100, 0, 50, 255, 0, 50, 100, 255]));
    expect(input).toHaveLength(6);
    expect(input[0]).toBeCloseTo((1 - 0.485) / 0.229);
    expect(input[2]).toBeCloseTo(-0.456 / 0.224);
    expect(input[4]).toBeCloseTo((0.5 - 0.406) / 0.225);
    expect(prepareInput(new Uint8ClampedArray(4)).every(Number.isFinite)).toBe(true);
  });

  it('clears faint background, preserves soft edges and makes the foreground opaque', () => {
    const alpha = alphaMask(Float32Array.of(0, 0.02, 0.5, 0.98, 1));
    expect([...alpha]).toEqual([0, 0, 128, 255, 255]);
  });

  it('rejects flat and non-finite predictions', () => {
    expect(() => alphaMask(Float32Array.of(1, 1))).toThrow('無法辨識');
    expect(() => alphaMask(Float32Array.of(0, NaN))).toThrow('無法辨識');
  });
});
