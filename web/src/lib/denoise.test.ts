import { describe, expect, it } from 'vitest';
import { Denoiser, expIntegral, NoiseMeter, type DenoiseLevel } from './denoise';

const RATE = 16_000;

/** 固定的常態分布雜音，每次結果相同。 */
function noise(length: number, level: number, seed = 7): Float32Array {
  let state = seed;
  const random = () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
  return Float32Array.from({ length }, () => level * Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random()));
}

/** 一秒有聲音、一秒停頓。 */
const talk = (length: number) => Float32Array.from({ length }, (_, index) =>
  (Math.floor(index / RATE) % 2 ? 0 : 0.2 * Math.sin((2 * Math.PI * 440 * index) / RATE) + 0.1 * Math.sin((2 * Math.PI * 1870 * index) / RATE)));
const add = (a: Float32Array, b: Float32Array) => a.map((value, index) => value + b[index]!);
const rms = (samples: Float32Array) => Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
const decibels = (ratio: number) => 20 * Math.log10(ratio);

function clean(planes: Float32Array[], level: DenoiseLevel, chunk = 4000, profile?: Float64Array): Float32Array[] {
  const each = (use: (piece: Float32Array[]) => void) => {
    for (let from = 0; from < planes[0]!.length; from += chunk) use(planes.map((plane) => plane.subarray(from, from + chunk)));
  };
  const meter = new NoiseMeter(RATE, planes.length);
  each((piece) => meter.push(piece));
  const denoiser = new Denoiser(profile ?? meter.profile(), RATE, planes.length, level);
  const parts: Float32Array[][] = [];
  each((piece) => parts.push(denoiser.push(piece)));
  parts.push(denoiser.finish());
  return planes.map((_, channel) => Float32Array.from(parts.flatMap((part) => [...part[channel]!])));
}

describe('denoising', () => {
  const length = RATE * 8;
  const voice = talk(length);
  const noisy = add(voice, noise(length, 0.01));
  /** 停頓的中間，避開聲音的頭尾。 */
  const pause = (samples: Float32Array) => samples.subarray(RATE * 3.2, RATE * 3.8);
  const speech = (samples: Float32Array) => samples.subarray(RATE * 4.2, RATE * 4.8);

  it('turns the noise down further at each level and leaves the sound alone', () => {
    const drops = (['light', 'normal', 'strong'] as const).map((level) => {
      const [out] = clean([noisy], level);
      expect(out).toHaveLength(length);
      expect(Math.abs(decibels(rms(speech(out!)) / rms(speech(voice))))).toBeLessThan(0.3);
      return decibels(rms(pause(out!)) / rms(pause(noisy)));
    });
    expect(drops[0]).toBeCloseTo(-10, 0);
    expect(drops[1]).toBeLessThan(-13);
    expect(drops[2]).toBeLessThan(drops[1]! - 2);
  });

  it('gives back exactly the same sound when there is no noise to remove', () => {
    const [out] = clean([noisy], 'strong', 777, new Float64Array(257));
    noisy.forEach((value, index) => { if (Math.abs(out![index]! - value) > 1e-6) throw new Error(`differs at ${index}`); });
  });

  it('does not depend on how the sound is cut into pieces', () => {
    const [once] = clean([noisy], 'normal', length);
    const [pieces] = clean([noisy], 'normal', 331);
    expect(once!.reduce((most, value, index) => Math.max(most, Math.abs(value - pieces![index]!)), 0)).toBeLessThan(1e-6);
  });

  it('keeps channels apart and handles more than two', () => {
    const silent = new Float32Array(length);
    const [left, right, third] = clean([noisy, silent, noisy], 'normal');
    expect(rms(right!)).toBeLessThan(1e-7);
    expect(rms(left!.map((value, index) => value - third![index]!))).toBeLessThan(1e-7);
    expect(rms(speech(left!))).toBeCloseTo(rms(speech(voice)), 2);
  });

  it('ignores digital silence when measuring, and does nothing without noise', () => {
    // 前半段是完全靜音，不能因此量不到後半段的雜音。
    const late = noisy.map((value, index) => (index < length / 2 ? 0 : value));
    const [out] = clean([late], 'normal');
    expect(decibels(rms(out!.subarray(RATE * 5.2, RATE * 5.8)) / rms(late.subarray(RATE * 5.2, RATE * 5.8)))).toBeLessThan(-12);
    const [none] = clean([new Float32Array(length)], 'strong');
    expect(rms(none!)).toBe(0);
  });

  it('keeps the length of sounds shorter than one frame', () => {
    for (const short of [1, 200, 700]) expect(clean([noise(short, 0.1)], 'normal')[0]).toHaveLength(short);
  });
});

it('knows the exponential integral', () => {
  expect(expIntegral(0.1)).toBeCloseTo(1.8229, 3);
  expect(expIntegral(1)).toBeCloseTo(0.2194, 3);
  expect(expIntegral(5)).toBeCloseTo(0.001148, 5);
});
