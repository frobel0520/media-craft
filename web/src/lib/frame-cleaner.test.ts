import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NoiseRequest, NoiseResponse } from '../workers/noise.worker';
import { FrameCleaner } from './frame-cleaner';

const [WIDTH, HEIGHT] = [192, 352];

/** 在同一個執行緒裡跑真正的 noise.worker.ts，每個都有自己的一份。 */
class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage: ((event: { data: NoiseResponse }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  private readonly scope: Promise<{ onmessage: (event: { data: NoiseRequest }) => void }>;
  /** 一次只載入一個，`self` 才不會互相蓋掉。 */
  private static loading: Promise<unknown> = Promise.resolve();

  constructor() {
    FakeWorker.all.push(this);
    const previous = FakeWorker.loading;
    this.scope = FakeWorker.loading = (async () => {
      await previous;
      const scope = { postMessage: (data: NoiseResponse) => { if (!this.closed) this.onmessage?.({ data }); }, onmessage: () => undefined };
      vi.stubGlobal('self', scope);
      vi.resetModules();
      await import('../workers/noise.worker');
      return scope;
    })();
  }

  postMessage(data: NoiseRequest) {
    void this.scope.then((scope) => scope.onmessage({ data }));
  }

  terminate() {
    this.closed = true;
  }
}

class FakeImageData {
  readonly data: Uint8ClampedArray;
  constructor(readonly width: number, readonly height: number) {
    this.data = new Uint8ClampedArray(width * height * 4);
  }
}

let seed = 1;
const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
const light = (x: number, y: number) => 70 + x / 8 + (Math.floor(y / 9) % 2) * 16;
function frame(size: number): ImageData {
  const image = new FakeImageData(WIDTH, HEIGHT);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const at = (y * WIDTH + x) * 4;
      for (let c = 0; c < 3; c++) image.data[at + c] = light(x, y) + (random() + random() + random() - 1.5) * 2 * size;
      image.data[at + 3] = 255;
    }
  }
  return image as unknown as ImageData;
}
/** 和沒有雜訊時差多少；可以只看其中幾列。 */
function error(image: ImageData, from = 0, to = HEIGHT): number {
  let sum = 0;
  for (let y = from; y < to; y++) for (let x = 0; x < WIDTH; x++) sum += (image.data[(y * WIDTH + x) * 4]! - light(x, y)) ** 2;
  return Math.sqrt(sum / WIDTH / (to - from));
}

beforeEach(() => {
  FakeWorker.all = [];
  seed = 1;
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('ImageData', FakeImageData);
  vi.stubGlobal('navigator', { hardwareConcurrency: 8 });
  vi.stubGlobal('window', { location: { href: 'https://example.com/' } });
  vi.stubGlobal('__VIDEO_WASM_VERSION__', 'test');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(await readFile('public/wasm/media_video.wasm'))));
});
afterEach(() => vi.unstubAllGlobals());

it('cleans frame after frame in bands, without a visible seam', async () => {
  const cleaner = await FrameCleaner.open({ width: WIDTH, height: HEIGHT });
  expect(FakeWorker.all).toHaveLength(2);
  expect(fetch).toHaveBeenCalledWith('https://example.com/wasm/media_video.wasm?v=test');
  let [noisy, cleaned] = [frame(9), frame(9)];
  for (let i = 0; i < 6; i++) {
    noisy = frame(9);
    const before = noisy.data.slice();
    cleaned = await cleaner.clean(noisy, 0.8);
    expect(noisy.data).toEqual(before);
  }
  expect(error(cleaned)).toBeLessThan(error(noisy) * 0.5);
  // 接縫在第 176 列。
  expect(error(cleaned, 172, 180)).toBeLessThan(error(noisy) * 0.55);
  cleaner.close();
  expect(FakeWorker.all.every(({ closed }) => closed)).toBe(true);
});

it('closes everything and explains when it cannot start', async () => {
  vi.mocked(fetch).mockImplementation(async () => new Response('missing', { status: 404 }));
  await expect(FrameCleaner.open({ width: WIDTH, height: HEIGHT })).rejects.toThrow('工具載入失敗，請檢查網路後重新整理頁面');
  expect(FakeWorker.all.every(({ closed }) => closed)).toBe(true);
  vi.mocked(fetch).mockImplementation(async () => new Response('not wasm'));
  await expect(FrameCleaner.open({ width: WIDTH, height: HEIGHT })).rejects.toThrow('請更新瀏覽器');
});
