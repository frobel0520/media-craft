import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ComposeRequest } from './video-compose';
import { cleanLast, cleanVideo, framesNear } from './video-noise';

const FPS = 10;
const { log, state } = vi.hoisted(() => ({
  log: { cleaned: [] as number[], opened: 0, closed: 0, disposed: 0, samplesClosed: 0 },
  state: { frames: 40, size: { width: 64, height: 48 } },
}));
/** 每一格用它是第幾格來代表。 */
interface Marked { frame: number }

vi.mock('mediabunny', () => ({
  VideoSampleSink: class {
    async *samples(start = 0, end = Infinity) {
      for (let frame = Math.max(0, Math.floor(start * FPS + 1e-6)); frame < state.frames && frame / FPS < end; frame++) {
        yield { timestamp: frame / FPS, close: () => { log.samplesClosed++; }, draw: (context: { frame: number }) => { context.frame = frame; } };
      }
    }
  },
}));
vi.mock('./video-fast', () => ({
  openVideo: () => ({ getPrimaryVideoTrack: async () => ({ getFirstTimestamp: async () => 0 }), dispose: () => { log.disposed++; } }),
}));
vi.mock('./frame-cleaner', () => ({
  FrameCleaner: {
    open: async (size: unknown) => {
      log.opened++;
      expect(size).toMatchObject(state.size);
      return { clean: async ({ frame }: Marked) => { log.cleaned.push(frame); return { frame: frame + 1000 }; }, close: () => { log.closed++; } };
    },
  },
}));
const { composeVideos } = vi.hoisted(() => ({ composeVideos: vi.fn() }));
vi.mock('./video-compose', () => ({ composeVideos }));

const file = new File(['x'], 'night.mp4');
const signal = () => new AbortController().signal;
const near = async (at: number) => (await framesNear(file, at, state.size, signal()) as unknown as Marked[]).map(({ frame }) => frame);

beforeEach(() => {
  Object.assign(log, { cleaned: [], opened: 0, closed: 0, disposed: 0, samplesClosed: 0 });
  Object.assign(state, { frames: 40, size: { width: 64, height: 48 } });
  composeVideos.mockReset();
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() {
      const context = { frame: -1, getImageData: (_x: number, _y: number, width: number, height: number) => ({ frame: context.frame, width, height }) };
      return context;
    }
  });
});
afterEach(() => vi.unstubAllGlobals());

it('starts from the frames that follow, backwards, so the wanted one comes last', async () => {
  expect(await near(1)).toEqual([15, 14, 13, 12, 11, 10]);
  expect(await near(0)).toEqual([5, 4, 3, 2, 1, 0]);
  expect([log.disposed, log.samplesClosed]).toEqual([2, 12]);
});

it('uses the frames before when the end is near, and whatever there is in a very short video', async () => {
  expect(await near(3.9)).toEqual([34, 35, 36, 37, 38, 39]);
  state.frames = 1;
  expect(await near(0)).toEqual([0]);
  state.frames = 0;
  await expect(near(0)).rejects.toThrow('讀不到影片的畫面');
});

it('keeps fewer frames in memory when they are very large', async () => {
  state.size = { width: 3840, height: 2160 };
  expect(await near(1)).toEqual([12, 11, 10]);
});

it('gives back the last frame, or nothing when stopped', async () => {
  const frames = [3, 2, 1].map((frame) => ({ frame, ...state.size })) as unknown as ImageData[];
  expect(await cleanLast(frames, 0.8, signal())).toEqual({ frame: 1001 });
  expect(await cleanLast(frames, 0.8, AbortSignal.abort())).toBeNull();
  expect(log.cleaned).toEqual([3, 2, 1]);
  expect([log.opened, log.closed]).toEqual([2, 2]);
});

const request = { file, trim: null, strength: 0.8, size: state.size, formatId: 'mp4-h264' as const, quality: 'high' as const, onProgress: vi.fn() };

it('warms up once, cleans every frame once, and shows a repeated frame again without cleaning it twice', async () => {
  const shown: number[] = [];
  const stops: (() => void)[] = [];
  const stopOutput = vi.fn();
  composeVideos.mockImplementation(async (given: ComposeRequest) => {
    given.registerAbort(stopOutput);
    expect(given).toMatchObject({ suffix: '-clean', clips: [{ file, trim: null, volume: 1 }] });
    for (const frame of [2, 2, 3, 4, 4]) {
      const picture = { ...state.size, seconds: frame / FPS, draw: (context: unknown) => { (context as Marked).frame = frame; } };
      await given.paint({ putImageData: (image: Marked) => shown.push(image.frame) } as never, [picture], 0, [1]);
    }
    return { fileName: 'night-clean.mp4' };
  });
  expect(await cleanVideo({ ...request, registerAbort: (stop) => stops.push(stop) })).toEqual({ fileName: 'night-clean.mp4' });
  expect(log.cleaned).toEqual([7, 6, 5, 4, 3, 2, 3, 4]);
  expect(shown).toEqual([1002, 1002, 1003, 1004, 1004]);
  expect([log.opened, log.closed]).toEqual([1, 1]);
  stops[0]!();
  expect(stopOutput).toHaveBeenCalled();
});

it('closes the workers when the output fails', async () => {
  composeVideos.mockImplementation(async (given: ComposeRequest) => {
    await given.paint({ putImageData: () => undefined } as never, [{ ...state.size, seconds: 0, draw: () => undefined }], 0, [1]);
    throw new Error('編碼失敗');
  });
  await expect(cleanVideo({ ...request, registerAbort: () => undefined })).rejects.toThrow('編碼失敗');
  expect(log.closed).toBe(1);
});
