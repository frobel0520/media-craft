import { describe, expect, it } from 'vitest';
import { VocalReducer, vocalProblem, type VocalLevel } from './vocals';

const RATE = 44_100;
const LENGTH = RATE;
const tone = (hz: number, gain = 0.3) => Float32Array.from({ length: LENGTH }, (_, at) => gain * Math.sin((2 * Math.PI * hz * at) / RATE));
const add = (...parts: Float32Array[]) => Float32Array.from({ length: LENGTH }, (_, at) => parts.reduce((sum, part) => sum + part[at]!, 0));
const nothing = new Float32Array(LENGTH);

function reduce(left: Float32Array, right: Float32Array, level: VocalLevel = 'remove', chunk = LENGTH) {
  const reducer = new VocalReducer(RATE, level);
  const out: [number[], number[]] = [[], []];
  const keep = (planes: Float32Array[]) => planes.forEach((plane, side) => out[side as 0 | 1].push(...plane));
  for (let at = 0; at < left.length; at += chunk) keep(reducer.push([left.subarray(at, at + chunk), right.subarray(at, at + chunk)]));
  keep(reducer.finish());
  return out;
}
/** 某個頻率的音量，避開頭尾。 */
const level = (samples: ArrayLike<number>, hz: number) => {
  let [re, im, count] = [0, 0, 0];
  for (let at = RATE / 5; at < LENGTH - RATE / 5; at++, count++) {
    re += samples[at]! * Math.cos((2 * Math.PI * hz * at) / RATE);
    im += samples[at]! * Math.sin((2 * Math.PI * hz * at) / RATE);
  }
  return (2 * Math.hypot(re, im)) / count;
};
const db = (value: number, from: number) => 20 * Math.log10(value / from + 1e-9);

describe('VocalReducer', () => {
  const singer = tone(440);
  const guitar = tone(700, 0.25);
  const piano = tone(1100, 0.2);
  const bass = tone(80);

  it('takes the singer out of the middle and leaves the instruments on their own sides', () => {
    const [left, right] = reduce(add(singer, bass, guitar), add(singer, bass, piano));
    for (const side of [left, right]) {
      expect(db(level(side, 440), 0.3)).toBeLessThan(-35);
      expect(db(level(side, 80), 0.3)).toBeCloseTo(0, 0);
    }
    expect(db(level(left, 700), 0.25)).toBeCloseTo(0, 0);
    expect(db(level(right, 1100), 0.2)).toBeCloseTo(0, 0);
    expect(level(right, 700)).toBeLessThan(0.005);
    expect(level(left, 1100)).toBeLessThan(0.005);
  });

  it('only turns the singer down when there should be something to sing along with', () => {
    const [left] = reduce(add(singer, guitar), add(singer, piano), 'guide');
    expect(db(level(left, 440), 0.3)).toBeGreaterThan(-13);
    expect(db(level(left, 440), 0.3)).toBeLessThan(-8);
  });

  it('removes only the shared part of something that leans to one side', () => {
    const [left, right] = reduce(tone(600, 0.4), tone(600, 0.1));
    expect(level(right, 600)).toBeLessThan(0.02);
    expect(level(left, 600)).toBeCloseTo(0.3, 1);
  });

  it('leaves sound that is only on one side, or turned upside down, alone', () => {
    const [left, right] = reduce(guitar, nothing);
    expect(Math.max(...left.map((value, at) => Math.abs(value - guitar[at]!)))).toBeLessThan(1e-4);
    expect(Math.max(...right.map(Math.abs))).toBeLessThan(1e-4);
    const [upright] = reduce(guitar, guitar.map((value) => -value));
    expect(Math.max(...upright.map((value, at) => Math.abs(value - guitar[at]!)))).toBeLessThan(1e-4);
  });

  it('gives the same length and the same sound however it is cut up', () => {
    const [left, right] = [add(singer, guitar), add(singer, piano)];
    const whole = reduce(left, right);
    const pieces = reduce(left, right, 'remove', 5001);
    expect(whole[0]).toHaveLength(LENGTH);
    expect(pieces[0]).toHaveLength(LENGTH);
    expect(Math.max(...whole[1].map((value, at) => Math.abs(value - pieces[1][at]!)))).toBeLessThan(1e-6);
  });
});

describe('vocalProblem', () => {
  const sound = (...planes: Float32Array[]) => ({ numberOfChannels: planes.length, getChannelData: (channel: number) => planes[channel]! }) as unknown as AudioBuffer;

  it('says why the singer cannot be told apart', () => {
    expect(vocalProblem(sound(tone(440)))).toContain('單聲道');
    expect(vocalProblem(sound(tone(440), tone(440)))).toContain('左右兩邊的聲音一樣');
    expect(vocalProblem(sound(tone(440), nothing, nothing))).toContain('超過兩個聲道');
  });

  it('accepts a normal stereo song', () => {
    expect(vocalProblem(sound(add(tone(440), tone(700)), tone(440)))).toBe('');
  });
});
