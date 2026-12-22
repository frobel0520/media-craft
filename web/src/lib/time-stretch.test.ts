import { describe, expect, it } from 'vitest';
import { TimeStretcher } from './time-stretch';

const RATE = 48_000;
const tone = (hz: number, seconds: number, gain = 0.5) =>
  Float32Array.from({ length: Math.round(RATE * seconds) }, (_, i) => gain * Math.sin((2 * Math.PI * hz * i) / RATE));

/** 照解碼器的習慣一次給 1024 個取樣。 */
function stretch(planes: Float32Array[], speed: number, block = 1024): Float32Array[] {
  const stretcher = new TimeStretcher(speed, RATE, planes.length);
  const outputs: Float32Array[][] = [];
  for (let at = 0; at < planes[0]!.length; at += block) outputs.push(stretcher.push(planes.map((plane) => plane.slice(at, at + block))));
  outputs.push(stretcher.finish());
  return planes.map((_, channel) => Float32Array.from(outputs.flatMap((output) => Array.from(output[channel]!))));
}

/** 上升過零點的次數就是週期數。 */
function measuredHz(samples: Float32Array): number {
  let crossings = 0;
  for (let i = 1; i < samples.length; i++) if (samples[i - 1]! < 0 && samples[i]! >= 0) crossings += 1;
  return crossings / (samples.length / RATE);
}
const rms = (samples: Float32Array) => Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);

describe('TimeStretcher', () => {
  it.each([0.5, 0.75, 1.25, 1.5, 2])('at %sx changes the length but not the pitch or loudness', (speed) => {
    for (const hz of [60, 440, 3000]) {
      const [output] = stretch([tone(hz, 2)], speed);
      expect(output!.length).toBe(Math.round((RATE * 2) / speed));
      // 開頭與結尾各少算一點，那裡可能不是完整的週期。
      const middle = output!.slice(4800, -4800);
      expect(Math.abs(measuredHz(middle) / hz - 1)).toBeLessThan(0.02);
      expect(rms(middle)).toBeCloseTo(0.5 / Math.SQRT2, 1);
    }
  });

  it('joins the pieces without clicks', () => {
    const [output] = stretch([tone(440, 1)], 1.5);
    const largest = (samples: Float32Array) => samples.reduce((max, value, i) => (i ? Math.max(max, Math.abs(value - samples[i - 1]!)) : 0), 0);
    expect(largest(output!.slice(0, -2000))).toBeLessThan(largest(tone(440, 1)) * 1.1);
  });

  it('keeps events at the matching time', () => {
    // 1 秒處開始有聲音，2 倍速後應該在 0.5 秒處。
    const input = new Float32Array(RATE * 2);
    input.set(tone(440, 1), RATE);
    const [output] = stretch([input], 2);
    const first = output!.findIndex((value) => Math.abs(value) > 0.05);
    expect(Math.abs(first / RATE - 0.5)).toBeLessThan(0.03);
  });

  it('does not repeat a short sound when slowing down', () => {
    // 0.5 秒處響 0.1 秒，前後是很小聲的同一個音。
    const input = tone(1000, 1).map((value, i) => (i >= RATE * 0.5 && i < RATE * 0.6 ? value : value * 0.02));
    const [output] = stretch([input], 0.5);
    const loud: boolean[] = [];
    for (let i = 0; i + 240 <= output!.length; i += 240) loud.push(rms(output!.slice(i, i + 240)) > 0.1);
    expect(loud.filter((value, i) => value && !loud[i - 1])).toHaveLength(1);
  });

  it('moves both channels together', () => {
    const left = tone(330, 1);
    const [a, b] = stretch([left, left.map((value) => value * -0.5)], 1.25);
    expect(a!.every((value, i) => Math.abs(b![i]! + value * 0.5) < 1e-6)).toBe(true);
  });

  it('gives the same result however the input is split', () => {
    const input = tone(200, 0.6).map((value, i) => value + 0.1 * Math.sin(i * i * 1e-6));
    expect(stretch([input], 0.75, 333)).toEqual(stretch([input], 0.75, 9000));
  });

  it('handles silence and very short input', () => {
    expect(stretch([new Float32Array(RATE)], 2)[0]!.every((value) => value === 0)).toBe(true);
    expect(stretch([tone(440, 0.01)], 2)[0]!.length).toBe(240);
    expect(new TimeStretcher(2, RATE, 1).finish()[0]!.length).toBe(0);
  });
});
