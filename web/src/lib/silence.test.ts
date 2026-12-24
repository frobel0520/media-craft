import { describe, expect, it } from 'vitest';
import { applySilences, findSilences, LevelMeter, measureBuffer, silenceThreshold, type Levels } from './silence';

const RATE = 8000;
/** 依序放幾段固定音量的聲音，例如 [2, 0.5] 是 2 秒、振幅 0.5。 */
function sound(...parts: Array<[seconds: number, amplitude: number]>): Float32Array {
  return Float32Array.from(parts.flatMap(([seconds, amplitude]) => (
    Array.from({ length: Math.round(seconds * RATE) }, (_, at) => amplitude * Math.sin(at * 0.7))
  )));
}
function levelsOf(...planes: Float32Array[]): Levels {
  const meter = new LevelMeter();
  meter.add(planes, RATE, 0);
  return meter.finish(planes[0]!.length / RATE);
}
const normal = { minSec: 1, sensitivity: 0.4 };

describe('LevelMeter', () => {
  it('gives the same levels however the sound is divided', () => {
    const samples = sound([1.3, 0.5], [0.7, 0.01], [1, 0.3]);
    const pieces = new LevelMeter();
    for (let from = 0; from < samples.length; from += 1024) pieces.add([samples.subarray(from, from + 1024)], RATE, from / RATE);
    const [whole, joined] = [levelsOf(samples).db, pieces.finish(3).db];
    expect(joined).toHaveLength(150);
    joined.forEach((db, step) => expect(db).toBeCloseTo(whole[step]!, 3));
  });

  it('uses the louder channel and treats missing sound as silence', () => {
    expect(levelsOf(sound([1, 0]), sound([1, 0.5])).db[10]).toBeCloseTo(-9, 0);
    const late = new LevelMeter();
    late.add([sound([1, 0.5])], RATE, 1);
    const { db } = late.finish(3);
    expect([db[10], db[120]]).toEqual([-80, -80]);
    expect(db[60]).toBeCloseTo(-9, 0);
  });

  it('skips sound from before the start', () => {
    const meter = new LevelMeter();
    meter.add([sound([1, 0], [1, 0.5])], RATE, -1);
    expect(meter.finish(1).db[0]).toBeCloseTo(-9, 0);
  });
});

describe('findSilences', () => {
  it('finds pauses in a noisy recording and leaves some room around the words', () => {
    const levels = levelsOf(sound([3, 0.4], [2, 0.01], [3, 0.3], [0.6, 0.01], [3, 0.4]));
    expect(findSilences(levels, normal)).toEqual([{ startSec: 3.15, endSec: 4.85 }]);
    expect(findSilences(levels, { ...normal, minSec: 0.5 })).toEqual([{ startSec: 3.15, endSec: 4.85 }, { startSec: 8.15, endSec: 8.45 }]);
  });

  it('cuts silence at the start and the end completely', () => {
    expect(findSilences(levelsOf(sound([2, 0], [3, 0.4], [1.5, 0])), normal)).toEqual([{ startSec: 0, endSec: 1.85 }, { startSec: 5.15, endSec: 6.5 }]);
  });

  it('cuts more when a little sound also counts as silence', () => {
    const levels = levelsOf(sound([3, 0.5], [2, 0.03], [3, 0.5], [2, 0.002], [3, 0.5]));
    expect(findSilences(levels, normal)).toHaveLength(1);
    expect(findSilences(levels, { ...normal, sensitivity: 0.55 })).toHaveLength(2);
  });

  it('leaves music and completely silent files alone', () => {
    expect(silenceThreshold(levelsOf(sound([5, 0.4], [5, 0.3])), 0.55)).toBeNull();
    expect(findSilences(levelsOf(sound([5, 0.4], [5, 0.3])), normal)).toEqual([]);
    expect(findSilences(levelsOf(sound([5, 0])), normal)).toEqual([]);
  });
});

describe('applySilences', () => {
  const whole = { startSec: 0, endSec: 20 };
  it('replaces what was found before but keeps cuts made by hand', () => {
    const own = { startSec: 1, endSec: 2 };
    const first = applySilences([own], [{ startSec: 5, endSec: 6 }, { startSec: 8, endSec: 9 }], whole, []);
    expect(first.cuts).toHaveLength(3);
    expect(applySilences(first.cuts, [{ startSec: 8, endSec: 9.5 }], whole, first.added).cuts).toEqual([own, { startSec: 8, endSec: 9.5 }]);
  });

  it('stays inside the selection', () => {
    expect(applySilences([], [{ startSec: 1, endSec: 4 }, { startSec: 9.95, endSec: 12 }], { startSec: 3, endSec: 10 }, []).cuts).toEqual([{ startSec: 3, endSec: 4 }]);
  });
});

it('reports progress and stops when asked to', async () => {
  const samples = sound([130, 0.1]);
  const source = { length: samples.length, sampleRate: RATE, numberOfChannels: 1, duration: 130, getChannelData: () => samples } as unknown as AudioBuffer;
  const seen: number[] = [];
  expect((await measureBuffer(source, (percent) => seen.push(percent))).db).toHaveLength(6500);
  expect(seen).toEqual([46, 92, 100]);
  const stop = new AbortController();
  await expect(measureBuffer(source, () => stop.abort(), stop.signal)).rejects.toThrow();
});
