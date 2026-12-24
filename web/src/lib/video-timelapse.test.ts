import type { InputVideoTrack, Output } from 'mediabunny';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Timeline } from './cuts';
import { encodeTimelapse, timelapseFps } from './video-timelapse';

const seen = vi.hoisted(() => ({ asked: [] as number[], added: [] as number[], open: 0 }));
vi.mock('mediabunny', () => ({
  AudioSample: class {},
  VideoSampleSink: class {
    async* samplesAtTimestamps(times: number[]) {
      for (const time of times) {
        seen.asked.push(time);
        if (time < 0.5) {
          yield null;
          continue;
        }
        seen.open++;
        yield { timestamp: time, setTimestamp(value: number) { this.timestamp = value; }, setDuration: () => undefined, close: () => { seen.open--; } };
      }
    }
  },
  VideoSampleSource: class {
    async add({ timestamp }: { timestamp: number }) { seen.added.push(timestamp); }
    close() { /* 沒有要做的事 */ }
  },
}));
beforeEach(() => { Object.assign(seen, { asked: [], added: [], open: 0 }); });

const makeOutput = () => ({ addVideoTrack: vi.fn(), start: vi.fn(async () => undefined), finalize: vi.fn(async () => undefined), cancel: vi.fn(async () => undefined) });
const run = (output: ReturnType<typeof makeOutput>, patch = {}) => encodeTimelapse({
  track: {} as InputVideoTrack, output: output as unknown as Output, video: { codec: 'avc' } as never,
  timeline: new Timeline([{ startSec: 0, endSec: 10 }]), startSec: 0, speed: 10, fps: 4, onProgress: () => undefined, isCancelled: () => false, ...patch,
});

describe('timelapseFps', () => {
  it('uses 30 frames per second unless the video has more or cannot fill it', () => {
    expect(timelapseFps(8, 30, 0)).toBe(30);
    expect(timelapseFps(8, 24, 0)).toBe(30);
    expect(timelapseFps(8, 120, 0)).toBe(60);
    expect(timelapseFps(4, 5, 0)).toBe(20);
    expect(timelapseFps(8, 30, 15)).toBe(15);
  });
});

describe('encodeTimelapse', () => {
  it('asks only for the frames it shows and spaces them evenly', async () => {
    const output = makeOutput();
    await run(output);
    expect(seen.asked.map((time) => Number(time.toFixed(2)))).toEqual([0, 2.5, 5, 7.5]);
    // 影片的開頭沒有畫面時，後面的時間不變。
    expect(seen.added).toEqual([0.25, 0.5, 0.75]);
    expect(seen.open).toBe(0);
    expect(output.finalize).toHaveBeenCalledOnce();
  });

  it('skips what was cut away', async () => {
    await run(makeOutput(), { timeline: new Timeline([{ startSec: 0, endSec: 4 }, { startSec: 20, endSec: 26 }]), startSec: 100 });
    expect(seen.asked.map((time) => Number(time.toFixed(2)))).toEqual([100, 102.5, 121, 123.5]);
  });

  it('stops and throws the output away when cancelled', async () => {
    const output = makeOutput();
    await run(output, { isCancelled: () => seen.added.length > 0 });
    expect(seen.added).toHaveLength(1);
    expect(seen.open).toBe(0);
    expect(output.cancel).toHaveBeenCalled();
    expect(output.finalize).not.toHaveBeenCalled();
  });
});
