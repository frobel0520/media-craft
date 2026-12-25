import { afterEach, describe, expect, it, vi } from 'vitest';
import { NO_AUDIO_EFFECTS, createAudioClip, joinSpans, readWavPcm, type AudioClip } from './audio-clip';

const RATE = 100;

function source(...channels: number[][]): AudioBuffer {
  return {
    length: channels[0].length,
    sampleRate: RATE,
    duration: channels[0].length / RATE,
    numberOfChannels: channels.length,
    getChannelData: (index: number) => Float32Array.from(channels[index]),
  } as unknown as AudioBuffer;
}

function samples(clip: AudioClip): number[] {
  return Array.from(clip.read(0, clip.frames), (value) => value / 32767);
}

const flat = Array.from({ length: 100 }, () => 0.5);
const ramp = Array.from({ length: 100 }, (_, at) => at / 200);

describe('createAudioClip', () => {
  it('leaves the samples alone without effects', () => {
    const out = samples(createAudioClip(source(ramp), '0.1', '0.2'));
    expect(out).toHaveLength(10);
    out.forEach((value, at) => expect(value).toBeCloseTo((10 + at) / 200, 3));
  });

  it('brings the clip to a fixed loudness without going over the limit', () => {
    const rate = 8000;
    const tone = (volume: number) => Float32Array.from({ length: rate * 3 }, (_, at) => volume * Math.sin((2 * Math.PI * 1000 * at) / rate));
    const make = (plane: Float32Array) => ({ length: plane.length, sampleRate: rate, duration: 3, numberOfChannels: 1, getChannelData: () => plane }) as unknown as AudioBuffer;
    const read = (plane: Float32Array) => {
      const clip = createAudioClip(make(plane), '0', '3', { ...NO_AUDIO_EFFECTS, volume: -16 });
      // 分成兩次讀，和一次讀完的結果相同。
      expect([...clip.read(0, 9000), ...clip.read(9000, clip.frames)]).toEqual([...clip.read(0, clip.frames)]);
      return samples(clip);
    };
    const [quiet, loud] = [read(tone(0.02)), read(tone(0.9))];
    const top = (values: number[]) => Math.max(...values.slice(8000, 16_000));
    expect(top(quiet)).toBeCloseTo(0.158, 1);
    expect(top(quiet) / top(loud)).toBeCloseTo(1, 1);
    const burst = tone(0.05);
    burst.set(tone(0.95).subarray(0, 400), 12_000);
    expect(Math.max(...read(burst))).toBeLessThanOrEqual(0.981);
  });

  it('fades from and to silence without touching the middle', () => {
    const effects = { ...NO_AUDIO_EFFECTS, fadeInSeconds: 0.2, fadeOutSeconds: 0.3 };
    const out = samples(createAudioClip(source(flat), '0', '1', effects));
    expect(out[0]).toBe(0);
    expect(out[10]).toBeCloseTo(0.25, 3);
    expect(out[20]).toBeCloseTo(0.5, 3);
    expect(out[69]).toBeCloseTo(0.5, 3);
    expect(out[99]).toBeCloseTo(0, 6);
    for (let at = 1; at < 20; at++) expect(out[at]).toBeGreaterThan(out[at - 1]);
    for (let at = 71; at < 100; at++) expect(out[at]).toBeLessThan(out[at - 1]);
  });

  it('reverses before fading, so the fade-in stays at the start', () => {
    const out = samples(createAudioClip(source(ramp), '0', '1', { ...NO_AUDIO_EFFECTS, reverse: true, fadeInSeconds: 0.1 }));
    expect(out[0]).toBe(0);
    expect(out[50]).toBeCloseTo(49 / 200, 3);
  });

  it('normalizes by the loudest selected sample and keeps the channel balance', () => {
    const loudOutside = [1, ...Array.from({ length: 99 }, () => 0.1)];
    const quiet = Array.from({ length: 100 }, () => -0.05);
    const out = samples(createAudioClip(source(loudOutside, quiet), '0.5', '1', { ...NO_AUDIO_EFFECTS, volume: 'peak' as const }));
    expect(out[0]).toBeCloseTo(0.891, 2);
    expect(out[1]).toBeCloseTo(-0.4456, 2);
  });

  it('reaches the target peak even when the loudest part is faded', () => {
    const loudStart = [1, ...Array.from({ length: 99 }, () => 0.2)];
    const effects = { ...NO_AUDIO_EFFECTS, volume: 'peak' as const, fadeInSeconds: 0.5 };
    expect(Math.max(...samples(createAudioClip(source(loudStart), '0', '1', effects)))).toBeCloseTo(0.891, 2);
  });

  it('keeps silence silent when normalizing', () => {
    const silent = source(Array.from({ length: 100 }, () => 0));
    expect(samples(createAudioClip(silent, '0', '1', { ...NO_AUDIO_EFFECTS, volume: 'peak' as const })).every((v) => v === 0)).toBe(true);
  });

  it('rejects fades longer than the selection', () => {
    const effects = { ...NO_AUDIO_EFFECTS, fadeInSeconds: 0.3, fadeOutSeconds: 0.3 };
    expect(() => createAudioClip(source(flat), '0', '0.5', effects)).toThrow('淡入加淡出的時間比輸出的片段長');
  });
});

it('gives the same samples in pieces as in one go', () => {
  const effects = { fadeInSeconds: 0.2, fadeOutSeconds: 0.2, volume: 'peak' as const, reverse: true };
  const clip = createAudioClip(source(ramp, flat), '0.1', '0.95', effects);
  const pieces = [0, 30, 60].flatMap((from) => [...clip.read(from, 30)]);
  expect(pieces).toEqual([...clip.read(0, clip.frames)]);
  expect(pieces).toHaveLength(85 * 2);
});

it('limits only WAV, which has to fit in memory at once', () => {
  const read = (_: number, count: number) => new Int16Array(count);
  expect(readWavPcm({ sampleRate: RATE, channels: 1, frames: 10, read }).byteLength).toBe(20);
  expect(() => readWavPcm({ sampleRate: RATE, channels: 2, frames: 25 * 1024 * 1024, read })).toThrow('改用 M4A');
});

describe('joinSpans', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('copies the kept parts of every channel one after another', () => {
    vi.stubGlobal('AudioBuffer', class {
      planes: Float32Array[];
      constructor({ length, numberOfChannels }: AudioBufferOptions) {
        this.planes = Array.from({ length: numberOfChannels! }, () => new Float32Array(length));
      }
      getChannelData = (index: number) => this.planes[index]!;
    });
    const joined = joinSpans(source(ramp, flat), [{ startSec: 0.1, endSec: 0.2 }, { startSec: 0.5, endSec: 0.6 }]);
    const expected = [...ramp.slice(10, 20), ...ramp.slice(50, 60)];
    // 接合處前後各有一個取樣是 0。
    expected[9] = expected[10] = 0;
    Array.from(joined.getChannelData(0)).forEach((value, at) => expect(value).toBeCloseTo(expected[at]!, 5));
    expect(joined.getChannelData(1)).toHaveLength(20);
  });

  it('explains when there is not enough memory', () => {
    vi.stubGlobal('AudioBuffer', class { constructor() { throw new RangeError('too long'); } });
    expect(() => joinSpans(source(flat), [{ startSec: 0, endSec: 0.5 }])).toThrow('裝置的記憶體不夠');
  });
});
