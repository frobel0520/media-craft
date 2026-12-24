import { describe, expect, it } from 'vitest';
import type { Stereo } from './audio-join';
import { addMusic, Limiter, scaleSound, type MusicMix } from './music-mix';

const flat = (length: number, value: number): Stereo => [new Float32Array(length).fill(value), new Float32Array(length).fill(-value)];
const mix = (options: Partial<MusicMix>): MusicMix => ({
  music: flat(1000, 0.5), startFrame: 0, loop: true, volume: 1, originalVolume: 1, fadeOutFrames: 0, totalFrames: 10_000, ...options,
});
const near = (value: number) => expect.closeTo(value, 4);

describe('addMusic', () => {
  it('sets the volume of both sounds', () => {
    const [left, right] = addMusic(flat(1000, 0.4), 0, mix({ volume: 0.2, originalVolume: 0.5 }));
    expect([left[500], right[500]]).toEqual([near(0.3), near(-0.3)]);
    expect(addMusic(flat(1000, 0.4), 0, mix({ originalVolume: 0 }))[0][500]).toBeCloseTo(0.5);
  });

  it('repeats short music from the chosen start, or stops when it ends', () => {
    const ramp = Float32Array.from({ length: 2000 }, (_, index) => index / 2000);
    const music: Stereo = [ramp, ramp];
    const at = (from: number, options: Partial<MusicMix>) => addMusic(flat(1, 0), from, mix({ music, startFrame: 1000, ...options }))[0][0];
    expect(at(500, {})).toBeCloseTo(0.75);
    expect(at(1500, {})).toBeCloseTo(0.75);
    expect(at(1500, { loop: false })).toBe(0);
    // 接合處的音量是 0 附近，不會有突然的聲音。
    expect(Math.abs(at(999, {}) - at(1000, {}))).toBeLessThan(0.01);
  });

  it('fades out at the end of the video without touching the original sound', () => {
    const options = { loop: false, music: flat(10_000, 0.5), fadeOutFrames: 1000, totalFrames: 5000 };
    const at = (from: number) => addMusic(flat(1, 0.1), from, mix(options))[0][0];
    expect([at(3000), at(4500), at(5000)]).toEqual([near(0.6), near(0.35), near(0.1)]);
  });
});

describe('Limiter', () => {
  const run = (blocks: Stereo[]) => {
    const limiter = new Limiter();
    return [...blocks.flatMap((block) => [...limiter.push(block)]), ...limiter.end()];
  };

  it('leaves quiet sound as it is', () => {
    const blocks = [flat(960, 0.3), flat(960, 0.9)];
    expect(run(blocks)).toEqual(blocks);
  });

  it('makes quiet sound louder without going over the limit', () => {
    const blocks = [flat(960, 0.1), flat(960, 0.5), flat(960, 0.1)].map((block) => scaleSound(block, 3));
    const left = run(blocks).flatMap(([plane]) => [...plane]);
    expect(left[0]).toBeCloseTo(0.3);
    expect(Math.max(...left)).toBeLessThanOrEqual(0.9801);
  });

  it('turns loud parts down before they start and never jumps', () => {
    const output = run([...Array.from({ length: 3 }, () => flat(960, 0.5)), flat(960, 1.6), ...Array.from({ length: 60 }, () => flat(960, 0.5))]);
    const left = output.flatMap(([plane]) => [...plane]);
    expect(left).toHaveLength(64 * 960);
    expect(Math.max(...left)).toBeLessThanOrEqual(0.9801);
    const gains = left.map((value, index) => value / (Math.floor(index / 960) === 3 ? 1.6 : 0.5));
    expect(Math.max(...gains.slice(1).map((gain, index) => Math.abs(gain - gains[index]!)))).toBeLessThan(0.001);
    expect(gains[0]).toBeCloseTo(1);
    expect(gains.at(-1)).toBeCloseTo(1);
  });
});
