import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildGif, gifCanvasSize, isGif, placeImage, type GifBuildOptions, type GifFrameSource } from './gif-build';
import type { MediaWasmEngine } from './wasm-client';

const OPTIONS: GifBuildOptions = { side: 100, fit: 'contain', background: '#ffffff', dither: true, repeat: true };

it('follows the first picture and never enlarges it', () => {
  expect(gifCanvasSize(4000, 3000, 640)).toEqual({ width: 640, height: 480 });
  expect(gifCanvasSize(300, 1200, 640)).toEqual({ width: 160, height: 640 });
  expect(gifCanvasSize(200, 100, 640)).toEqual({ width: 200, height: 100 });
  expect(gifCanvasSize(9000, 1, 100)).toEqual({ width: 100, height: 1 });
});

it('centres pictures with another shape, with borders or cropped', () => {
  const canvas = { width: 100, height: 50 };
  expect(placeImage({ width: 200, height: 200 }, canvas, 'contain')).toEqual({ x: 25, y: 0, width: 50, height: 50 });
  expect(placeImage({ width: 200, height: 200 }, canvas, 'cover')).toEqual({ x: 0, y: -25, width: 100, height: 100 });
  // 比第一張小的圖片會放大，畫面才會一致。
  expect(placeImage({ width: 10, height: 5 }, canvas, 'contain')).toEqual({ x: 0, y: 0, width: 100, height: 50 });
});

describe('buildGif', () => {
  const engine = { beginGif: vi.fn(), addGifFrame: vi.fn(), finishGif: vi.fn(() => new Uint8Array([1])) };
  const closed = vi.fn();
  const build = (sizes: Array<[number, number]>, options = OPTIONS, progress: number[] = []) => {
    const frames = sizes.map(([width, height], at) => ({ file: Object.assign(new File(['x'], `${at}.png`), { width, height }), seconds: 0.5 + at }));
    return buildGif(engine as unknown as MediaWasmEngine, frames, options, (done) => progress.push(done));
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('createImageBitmap', async (file: File & { width: number; height: number }) => {
      if (!file.width) throw new Error('broken');
      return { width: file.width, height: file.height, close: closed };
    });
    vi.stubGlobal('OffscreenCanvas', class {
      constructor(public width: number, public height: number) {}
      getContext() {
        return {
          canvas: this, clearRect() {}, fillRect() {}, drawImage() {}, putImageData() {},
          getImageData: () => ({ data: new Uint8ClampedArray(this.width * this.height * 4) }),
        };
      }
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('adds every picture at the size of the first one with its own time', async () => {
    const progress: number[] = [];
    const { info } = await build([[400, 200], [50, 900]], OPTIONS, progress);
    expect(info).toEqual({ width: 100, height: 50, frames: 2, durationMs: 2000 });
    expect(engine.beginGif).toHaveBeenCalledExactlyOnceWith(100, 50, { ...OPTIONS, plays: 0 });
    expect(engine.addGifFrame.mock.calls.map(([bytes, delay]) => [bytes.length, delay])).toEqual([[20_000, 50], [20_000, 150]]);
    expect([progress, closed.mock.calls.length]).toEqual([[1, 2], 2]);
  });

  it('names the picture that cannot be read and refuses unreasonable totals', async () => {
    await expect(build([[400, 200], [0, 0]])).rejects.toThrow(/^1\.png：無法讀取這張圖片/);
    const many = Array.from({ length: 50 }, (): [number, number] => [1600, 1600]);
    await expect(build(many, { ...OPTIONS, side: 1600 })).rejects.toThrow(/^畫面數量與尺寸合計太大/);
    expect(engine.finishGif).not.toHaveBeenCalled();
  });

  it('puts every frame of a GIF in between, with the times it already has', async () => {
    vi.stubGlobal('ImageData', class { constructor(public data: Uint8ClampedArray, public width: number) {} });
    const gif = (frames: number) => ({ file: new File(['gif'], 'a.gif'), gif: { width: 40, height: 20, frames, durationMs: 0 } });
    const source: GifFrameSource[] = [gif(2), { file: Object.assign(new File(['x'], 'b.png'), { width: 9, height: 9 }), seconds: 1 }, gif(2)];
    const finished = vi.fn();
    const gifFrames = vi.fn(function* () {
      try {
        for (const delay of [7, 65_535]) yield { pixels: new Uint8Array(40 * 20 * 4), delay, count: 2 };
      } finally {
        finished();
      }
    });
    const progress: number[] = [];
    const run = (sources: GifFrameSource[]) => buildGif({ ...engine, gifFrames } as unknown as MediaWasmEngine, sources, OPTIONS, (done) => progress.push(done));
    const { info } = await run(source);
    expect(engine.beginGif).toHaveBeenCalledExactlyOnceWith(40, 20, { ...OPTIONS, plays: 0 });
    expect(engine.addGifFrame.mock.calls.map(([, delay]) => delay)).toEqual([7, 65_535, 100, 7, 65_535]);
    expect([info.frames, info.durationMs, progress]).toEqual([5, 1_311_840, [1, 2, 3, 4, 5]]);
    // 太大時不會開始，也會放掉正在讀的 GIF。
    finished.mockClear();
    await expect(run([gif(400_000)])).rejects.toThrow(/^畫面數量與尺寸合計太大/);
    expect(finished).toHaveBeenCalledOnce();
  });

  it('recognises a GIF by its type or name', () => {
    expect([new File([], 'a', { type: 'image/gif' }), new File([], 'A.GIF'), new File([], 'gif.png', { type: 'image/png' })].map(isGif)).toEqual([true, true, false]);
  });
});
