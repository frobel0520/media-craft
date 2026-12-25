import { describe, expect, it } from 'vitest';
import type { Stereo } from './audio-join';
import { LoudnessMeter } from './loudness';
import { Limiter, scaleSound } from './music-mix';

const tone = (seconds: number, volume: number, rate = 48_000, hertz = 997) =>
  Float32Array.from({ length: seconds * rate }, (_, index) => volume * Math.sin((2 * Math.PI * hertz * index) / rate));

function measure(planes: readonly Float32Array[], rate = 48_000): LoudnessMeter {
  const meter = new LoudnessMeter(rate);
  for (let from = 0; from < planes[0]!.length; from += 1000) meter.push(planes.map((plane) => plane.subarray(from, from + 1000)));
  return meter;
}

describe('LoudnessMeter', () => {
  // 標準的定義：一個聲道放滿格的 997 Hz 是 -3.01 LUFS，兩個聲道就是 0。
  it.each([48_000, 44_100, 16_000, 96_000])('follows the standard at %d Hz', (rate) => {
    const plane = tone(2, 0.1, rate);
    expect(measure([plane, plane], rate).loudness).toBeCloseTo(-20, 1);
    expect(measure([plane, new Float32Array(plane.length)], rate).loudness).toBeCloseTo(-23, 1);
    expect(measure([plane], rate).loudness).toBeCloseTo(-20, 1);
  });

  it('hears low notes as quieter and high notes as louder', () => {
    const at = (hertz: number) => measure([tone(1, 0.1, 48_000, hertz)]).loudness!;
    expect(at(40)).toBeLessThan(-23);
    expect(at(6000)).toBeGreaterThan(-17.5);
  });

  it('does not count pauses, and gives no answer for silence', () => {
    const withPause = new Float32Array(48_000 * 8);
    withPause.set(tone(2, 0.1));
    withPause.set(tone(2, 0.1), 48_000 * 6);
    expect(Math.abs(measure([withPause]).loudness! + 20)).toBeLessThan(0.6);
    expect(measure([new Float32Array(48_000)]).loudness).toBeNull();
    expect(measure([tone(0.2, 0.1)]).loudness).toBeNull();
    expect(measure([new Float32Array(48_000)]).gainTo(-16)).toBe(1);
  });

  it('gives the gain for a target, but never makes noise extremely loud', () => {
    expect(measure([tone(2, 0.1)]).gainTo(-16)).toBeCloseTo(10 ** (4 / 20), 2);
    expect(measure([tone(2, 0.5)]).gainTo(-16)).toBeLessThan(0.33);
    expect(measure([tone(2, 0.001)]).gainTo(-16)).toBeCloseTo(10 ** (30 / 20), 1);
  });

  it('makes up for the moments that are turned down, and matches the limiter', () => {
    const sound = tone(6, 0.08);
    for (let at = 48_000; at < 48_000 * 6; at += 96_000) sound.set(tone(0.05, 0.9), at);
    const meter = measure([sound]);
    const gain = meter.gainTo(-16);
    const limits = meter.limits(gain);
    const limiter = new Limiter();
    const output: Stereo[] = [];
    for (let from = 0; from < sound.length; from += 960) {
      const block = sound.subarray(from, from + 960);
      output.push(...limiter.push(scaleSound([block, block], gain)));
    }
    output.push(...limiter.end());
    const left = new Float32Array(sound.length);
    output.forEach(([plane], index) => left.set(plane, index * 960));
    expect(left.reduce((top, value) => Math.max(top, value), 0)).toBeLessThanOrEqual(0.9801);
    expect(Math.abs(measure([left]).loudness! + 16)).toBeLessThan(0.5);
    for (const step of [0, 49, 50, 51, 120]) {
      const at = step * 960 + 959 - 12;
      const level = left[at]! / (sound[at]! * gain);
      expect(level).toBeCloseTo(limits[step]!, 1);
    }
  });
});
