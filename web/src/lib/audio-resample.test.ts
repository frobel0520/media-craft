import { describe, expect, it } from 'vitest';
import { Resampler } from './audio-resample';

const tone = (rate: number, hz: number, seconds: number) =>
  Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate));

/** 每次放進不同長度的小段，模擬影片裡一塊一塊的聲音。 */
function convert(input: Float32Array, from: number, to: number, block = 1000): Float32Array {
  const resampler = new Resampler(from, to, 1);
  const parts: Float32Array[] = [];
  for (let at = 0; at < input.length; at += block) parts.push(resampler.push([input.slice(at, at + block)])[0]!);
  parts.push(resampler.finish()[0]!);
  const output = new Float32Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) {
    output.set(part, at);
    at += part.length;
  }
  return output;
}

/** 頭尾各 5 毫秒不比，那裡本來就會受到前後靜音影響。 */
function worstError(actual: Float32Array, expected: Float32Array, rate: number): number {
  const edge = Math.round(rate * 0.005);
  let worst = 0;
  for (let i = edge; i < expected.length - edge; i++) worst = Math.max(worst, Math.abs(actual[i]! - expected[i]!));
  return worst;
}

describe('Resampler', () => {
  it.each([[44_100, 48_000], [48_000, 44_100], [22_050, 48_000], [96_000, 48_000], [8_000, 48_000]])('keeps a 1 kHz tone intact from %i to %i Hz', (from, to) => {
    const output = convert(tone(from, 1000, 0.5), from, to);
    expect(output.length).toBe(Math.round(to * 0.5));
    expect(worstError(output, tone(to, 1000, 0.5), to)).toBeLessThan(0.002);
  });

  it('gives the same result however the sound is cut up', () => {
    const input = tone(44_100, 3000, 0.2);
    const whole = convert(input, 44_100, 48_000, input.length);
    for (const block of [1, 37, 1024]) expect(worstError(convert(input, 44_100, 48_000, block), whole, 48_000)).toBeLessThan(1e-6);
  });

  it('removes sounds the new rate cannot hold instead of turning them into noise', () => {
    const output = convert(tone(48_000, 15_000, 0.2), 48_000, 16_000);
    expect(worstError(output, new Float32Array(output.length), 16_000)).toBeLessThan(0.002);
  });

  it('leaves the sound untouched when the rate stays the same', () => {
    const input = tone(48_000, 440, 0.05);
    const output = convert(input, 48_000, 48_000);
    expect(output.length).toBe(input.length);
    expect(Math.max(...output.map((value, i) => Math.abs(value - input[i]!)))).toBeLessThan(1e-6);
  });
});
