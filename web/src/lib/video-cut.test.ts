import type { AudioSample, VideoSample } from 'mediabunny';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Timeline } from './cuts';
import { chain, cutFrames, cutSound } from './video-cut';

const made = vi.hoisted(() => [] as Array<{ data: Float32Array; timestamp: number }>);
vi.mock('mediabunny', () => ({
  AudioSample: class {
    constructor(init: { data: Float32Array; timestamp: number }) { made.push(init); }
  },
}));
afterEach(() => { made.length = 0; });

const timeline = new Timeline([{ startSec: 0, endSec: 1 }, { startSec: 3, endSec: 4 }]);

function frame(timestamp: number, duration: number) {
  const sample = {
    timestamp, duration,
    setTimestamp(value: number) { sample.timestamp = value; },
    setDuration(value: number) { sample.duration = value; },
    clone: () => frame(sample.timestamp, sample.duration),
    close: vi.fn(),
  };
  return sample as unknown as VideoSample;
}
const times = (samples: VideoSample[]) => samples.map(({ timestamp, duration }) => [timestamp, duration]);

describe('cutFrames', () => {
  const cut = cutFrames(timeline);

  it('moves later frames forward and drops the ones cut away', () => {
    expect(times(cut(frame(0.5, 0.25)))).toEqual([[0.5, 0.25]]);
    expect(times(cut(frame(2, 0.25)))).toEqual([]);
    expect(times(cut(frame(3.5, 0.25)))).toEqual([[1.5, 0.25]]);
  });

  it('shortens a frame at the edge of a cut', () => {
    expect(times(cut(frame(0.75, 0.5)))).toEqual([[0.75, 0.25]]);
    expect(times(cut(frame(2.75, 0.5)))).toEqual([[1, 0.25]]);
    // 只差一點點的是時間誤差。
    expect(times(cut(frame(0.9999, 0.25)))).toEqual([]);
  });

  it('shows a still frame in every part it covers', () => {
    expect(times(cut(frame(0.5, 3)))).toEqual([[0.5, 0.5], [1, 0.5]]);
  });

  it('keeps frames whose length is unknown', () => {
    expect(times(cut(frame(3, 0)))).toEqual([[1, 0]]);
    expect(times(cut(frame(1, 0)))).toEqual([]);
  });
});

describe('cutSound', () => {
  it('joins the kept parts without a click', () => {
    const sampleRate = 1000;
    const sound = (timestamp: number, numberOfFrames: number) => ({
      timestamp, numberOfFrames, sampleRate, numberOfChannels: 1,
      copyTo: (plane: Float32Array, { frameCount }: { frameCount: number }) => { expect(plane.length).toBe(frameCount); plane.fill(1); },
    }) as unknown as AudioSample;
    const cut = cutSound(timeline);
    cut(sound(0, 1500));
    cut(sound(1.5, 1000));
    cut(sound(2.5, 1500));
    expect(made.map(({ timestamp, data }) => [timestamp, data.length])).toEqual([[0, 1000], [1, 1000]]);
    expect(made[0]!.data[0]).toBe(1);
    expect(made[0]!.data[999]).toBe(0);
    expect(made[1]!.data[0]).toBe(0);
    expect(made[1]!.data[999]).toBe(1);
  });
});

describe('chain', () => {
  it('skips missing steps', () => {
    const step = (sample: VideoSample) => [sample];
    expect(chain(step, undefined)).toBe(step);
    expect(chain(null, step)).toBe(step);
    expect(chain(undefined, null)).toBeUndefined();
  });

  it('releases what the second step did not pass on, but never the original', () => {
    const [original, kept, dropped] = [frame(0, 1), frame(1, 1), frame(2, 1)];
    const run = chain<VideoSample>(() => [original, kept, dropped], (sample) => (sample === kept ? [sample] : []))!;
    expect(run(original)).toEqual([kept]);
    expect(original.close).not.toHaveBeenCalled();
    expect(kept.close).not.toHaveBeenCalled();
    expect(dropped.close).toHaveBeenCalledOnce();
  });
});
