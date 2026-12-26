import { describe, expect, it } from 'vitest';
import type { Stereo } from './audio-join';
import { findSpeech, levelAt, mixMusic, musicLevels, placeOf, type MusicPlan } from './audio-mix-plan';
import { STEPS_PER_SEC } from './loudness';

const power = (lufs: number) => 10 ** ((lufs + 0.691) / 10);
/** 每一段的長度（秒）與音量（LUFS）。 */
const recording = (...parts: [seconds: number, lufs: number][]) => parts.flatMap(([seconds, lufs]) => new Array<number>(Math.round(seconds * STEPS_PER_SEC)).fill(power(lufs)));
const runs = (speech: Uint8Array) => {
  const found: string[] = [];
  let from = -1;
  for (let step = 0; step <= speech.length; step++) {
    if (speech[step] && from < 0) from = step;
    if (!speech[step] && from >= 0) {
      found.push(`${(from / STEPS_PER_SEC).toFixed(1)}-${(step / STEPS_PER_SEC).toFixed(1)}`);
      from = -1;
    }
  }
  return found.join(' ');
};

describe('findSpeech', () => {
  it('bridges short pauses and keeps long ones', () => {
    const powers = recording([1, -70], [2, -20], [0.6, -70], [2, -22], [3, -70], [1, -20]);
    expect(runs(findSpeech({ loudness: -20, powers }))).toBe('1.0-5.6 8.6-9.6');
  });

  it('adapts to the noise of the recording, and ignores clicks', () => {
    const noisy = recording([2, -38], [2, -20], [2, -38], [0.04, -22], [2, -38]);
    expect(runs(findSpeech({ loudness: -20, powers: noisy }))).toBe('2.0-4.0');
    expect(runs(findSpeech({ loudness: null, powers: recording([2, -90]) }))).toBe('');
  });
});

const plan = (patch: Partial<MusicPlan> = {}): MusicPlan => ({
  speech: Uint8Array.from({ length: 10 * STEPS_PER_SEC }, (_, step) => Number(step < 3 * STEPS_PER_SEC || step >= 8 * STEPS_PER_SEC)),
  voiceLoudness: -20, musicLoudness: -14, volume: 0.5, duck: 'normal', leadSec: 4, tailSec: 5, ...patch,
});
const decibels = (levels: Float32Array, seconds: number) => 20 * Math.log10(levelAt(levels, seconds * STEPS_PER_SEC));

describe('musicLevels', () => {
  it('matches the loudness of the voice and turns down before the talking starts', () => {
    const levels = musicLevels(plan());
    expect(levels.length).toBe(19 * STEPS_PER_SEC + 1);
    // 比說話大聲 6 dB 的音樂先調成一樣，再乘上 50%。
    const full = -6 - 6.02;
    expect(decibels(levels, 2)).toBeCloseTo(full, 1);
    expect(decibels(levels, 4)).toBeCloseTo(full - 12, 0);
    expect(decibels(levels, 3.8)).toBeGreaterThan(full - 12);
    expect(decibels(levels, 5.5)).toBeCloseTo(full - 12, 1);
    // 說完之後慢慢變回來，下一句之前再變小聲。
    expect(decibels(levels, 7.6)).toBeGreaterThan(full - 12);
    expect(decibels(levels, 7.6)).toBeLessThan(full);
    expect(decibels(levels, 9)).toBeCloseTo(full, 1);
    expect(decibels(levels, 12)).toBeCloseTo(full - 12, 0);
  });

  it('fades in and out, also when it is very short', () => {
    const levels = musicLevels(plan());
    expect([levels[0], levels.at(-1)]).toEqual([0, 0]);
    expect(levelAt(levels, 0.5 * STEPS_PER_SEC)).toBeCloseTo(levelAt(levels, 2 * STEPS_PER_SEC) / 2, 3);
    const short = musicLevels(plan({ speech: new Uint8Array(20), leadSec: 0, tailSec: 0 }));
    expect(Math.max(...short)).toBeGreaterThan(0.2);
  });

  it('stays the same while talking when asked, and does not boost silence too much', () => {
    const flat = musicLevels(plan({ duck: 'none' }));
    expect(decibels(flat, 5.5)).toBeCloseTo(decibels(flat, 2), 3);
    expect(Math.max(...musicLevels(plan({ musicLoudness: -60, volume: 1 })))).toBe(4);
    expect(Math.max(...musicLevels(plan({ musicLoudness: null, volume: 1 })))).toBe(1);
  });
});

describe('mixMusic', () => {
  const music: Stereo = [new Float32Array(1000).fill(0.5), new Float32Array(1000).fill(-0.5)];
  const levels = new Float32Array(200).fill(0.5);
  const settings = { music, sampleRate: 1000, startSec: 0.2, loop: true, levels };

  it('adds the music on both sides without changing the given sound', () => {
    const voice = new Float32Array(100).fill(0.1);
    const [left, right] = mixMusic([voice, voice], 300, settings);
    expect([left[50], right[50]].map((value) => value!.toFixed(2))).toEqual(['0.35', '-0.15']);
    expect(voice[50]).toBeCloseTo(0.1);
  });

  it('repeats from the chosen start, or stops when it is over', () => {
    expect([placeOf(799, 1000, 200, true), placeOf(800, 1000, 200, true)]).toEqual([999, 200]);
    expect([placeOf(799, 1000, 200, false), placeOf(800, 1000, 200, false)]).toEqual([999, null]);
    const silence: Stereo = [new Float32Array(200), new Float32Array(200)];
    expect(mixMusic(silence, 700, { ...settings, loop: false })[0].map((value) => Number(value > 0)).reduce((sum, value) => sum + value)).toBe(100);
    expect(mixMusic(silence, 700, settings)[0][150]).toBeCloseTo(0.25);
  });
});
