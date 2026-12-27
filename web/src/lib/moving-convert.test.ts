import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { decodePng } from '../test/decode-png';
import { animatedPng, packArea } from './apng';
import { convertMoving, encodeWebpFrames, type MovingSettings } from './moving-convert';
import { gifPlays, gifTableBytes, inspectMoving, movingFrames, movingKind, type MovingKind, type ReadPicture } from './moving-image';
import { withPlays } from './moving-repeat';
import { gifDelays } from './moving-write';
import { joinBytes } from './png';
import { MediaWasmEngine } from './wasm-client';
import { animatedWebp, webpChunk, webpFile, webpHeader } from './webp-anim';

const SIZE = { width: 40, height: 24 };
const RED = [220, 40, 30, 255];
const BLUE = [20, 60, 200, 255];
let engine: MediaWasmEngine;

beforeAll(async () => {
  vi.stubGlobal('fetch', async () => new Response(await readFile('public/wasm/media_wasm.wasm')));
  engine = await MediaWasmEngine.load('core.wasm');
});
afterAll(() => vi.unstubAllGlobals());

/** 透明的畫面上，一條固定的藍色和一塊會移動的紅色。 */
function picture(left: number, under: readonly number[] = [0, 0, 0, 0]): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(SIZE.width * SIZE.height * 4);
  for (let y = 0, at = 0; y < SIZE.height; y++) {
    for (let x = 0; x < SIZE.width; x++, at += 4) out.set(y >= 20 ? BLUE : y >= 5 && y < 13 && x >= left && x < left + 9 ? RED : under, at);
  }
  return out;
}

function gif(frames: ReadonlyArray<readonly [pixels: Uint8ClampedArray, delay: number]>, plays: number): Uint8Array<ArrayBuffer> {
  engine.beginGif(SIZE.width, SIZE.height, { background: null, dither: false, plays });
  for (const [pixels, delay] of frames) engine.addGifFrame(new Uint8Array(pixels), delay);
  return engine.finishGif() as Uint8Array<ArrayBuffer>;
}

/** 測試環境沒有瀏覽器，PNG 自己解。 */
const readPng: ReadPicture = async (file) => decodePng(new Uint8Array(await file.arrayBuffer())).frames[0]!;
const settings = (target: MovingKind, more: Partial<MovingSettings> = {}): MovingSettings => ({ target, quality: 'exact', plays: null, background: null, ...more });
const convert = (bytes: Uint8Array<ArrayBuffer>, target: MovingKind, more?: Partial<MovingSettings>, read = readPng) => convertMoving(engine, bytes, settings(target, more), () => {}, read);
async function framesOf(bytes: Uint8Array<ArrayBuffer>, read: ReadPicture = readPng) {
  const found: Array<{ pixels: number[]; ms: number }> = [];
  for await (const { pixels, ms } of movingFrames(engine, bytes, read)) found.push({ pixels: [...pixels], ms });
  return found;
}

describe('convertMoving', () => {
  const pictures = [picture(2), picture(12), picture(12), picture(28)];
  const source = () => gif(pictures.map((pixels, index) => [pixels, [10, 5, 7, 40][index]!] as const), 3);

  it('turns a GIF into an APNG and back without changing a pixel, a time or the number of plays', async () => {
    const wanted = [{ pixels: [...pictures[0]!], ms: 100 }, { pixels: [...pictures[1]!], ms: 120 }, { pixels: [...pictures[3]!], ms: 400 }];
    const png = await convert(source(), 'png');
    expect(png.info).toEqual({ kind: 'png', ...SIZE, frames: 3, durationMs: 620, plays: 3, transparent: true });
    expect(decodePng(png.bytes).kind).toBe(3);
    expect(await framesOf(png.bytes)).toEqual(wanted);

    const back = await convert(png.bytes, 'gif');
    expect(back.info).toMatchObject({ kind: 'gif', frames: 3, durationMs: 620, plays: 3 });
    expect(await framesOf(back.bytes)).toEqual(wanted);
  });

  it('stores only the pixels that changed', async () => {
    const [first, second] = [picture(2, [255, 255, 255, 255]), picture(6, [255, 255, 255, 255])];
    const { bytes } = await convert(gif([[first, 10], [second, 10]], 0), 'png');
    const areas = decodePng(bytes).chunks.filter(({ type }) => type === 'fcTL').map(({ data }) => [...data.subarray(4, 20)].filter((_, at) => at % 4 === 3));
    expect(areas).toEqual([[40, 24, 0, 0], [13, 8, 2, 5]]);
    expect(decodePng(bytes).frames).toEqual([first, second]);
  });

  it('writes an animated WebP with the same size, times and number of plays', async () => {
    const { bytes, info } = await convert(source(), 'webp');
    expect(info).toEqual({ kind: 'webp', lossy: false, ...SIZE, frames: 3, durationMs: 620, plays: 3, transparent: true });
    expect(inspectMoving(engine, bytes)).toEqual(info);
    expect((await convert(source(), 'webp', { plays: 0 })).info.plays).toBe(0);
  });

  it('makes a plain picture when nothing moves', async () => {
    const still = gif([[pictures[0]!, 10]], 0);
    const png = await convert(still, 'png');
    expect(decodePng(png.bytes).chunks.some(({ type }) => type === 'acTL')).toBe(false);
    expect(decodePng(png.bytes).frames).toEqual([pictures[0]]);
    const webp = await convert(still, 'webp');
    expect(webp.info).toEqual({ kind: 'webp', lossy: false, ...SIZE, frames: 1, durationMs: 0, plays: 1, transparent: true });
    expect(new TextDecoder().decode(webp.bytes.subarray(12, 16))).toBe('VP8L');
  });

  it('keeps every color when there are more than 256', async () => {
    const [left, right] = [0, 90].map((base) => {
      const out = picture(3);
      for (let pixel = 0; pixel < 400; pixel++) out.set([base + (pixel % 100), pixel >> 2, 200, pixel % 2 ? 128 : 255], pixel * 4);
      return out;
    }) as [Uint8ClampedArray<ArrayBuffer>, Uint8ClampedArray<ArrayBuffer>];
    const whole = { x: 0, y: 0, ...SIZE };
    const frames = await Promise.all([left, right].map(async (pixels) => ({ area: whole, delay: [1, 5] as const, blends: false, packed: await packArea(pixels, SIZE.width, whole, 4) })));
    const { bytes } = await convert(animatedPng(SIZE, null, 0, frames), 'png');
    expect(decodePng(bytes).kind).toBe(6);
    expect(decodePng(bytes).frames).toEqual([left, right]);
  });

  it('fills what is see-through when a color is chosen', async () => {
    const { bytes } = await convert(source(), 'gif', { background: '#ffffff' });
    expect((await framesOf(bytes))[0]!.pixels).toEqual([...picture(2, [255, 255, 255, 255])]);
  });

  it('counts up to 99 percent', async () => {
    const seen: number[] = [];
    await convertMoving(engine, source(), settings('png'), (percent) => seen.push(percent), readPng);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(seen.at(-1)).toBe(99);
  });
});

describe('gifDelays', () => {
  it('spreads the rounding so the animation stays as long as before', () => {
    const delayOf = gifDelays();
    expect([33, 33, 33, 33, 34, 34].map(delayOf)).toEqual([3, 4, 3, 3, 4, 3]);
  });
  it('never goes below what browsers can show', () => {
    const delayOf = gifDelays();
    expect([12, 12, 12, 100].map(delayOf)).toEqual([2, 2, 2, 8]);
  });
});

describe('movingFrames', () => {
  const [A, B, C, NONE] = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 128], [0, 0, 0, 0]];
  const read = (...colors: number[][]): ReadPicture => async (_file, width, height) => {
    const color = colors.shift()!;
    return Uint8ClampedArray.from({ length: width * height * 4 }, (_, at) => color[at % 4]!);
  };
  /** 4 × 2 的畫面，只看最左與最右的像素。 */
  const ends = async (bytes: Uint8Array<ArrayBuffer>, picker: ReadPicture) => (await framesOf(bytes, picker)).map(({ pixels, ms }) => [pixels.slice(0, 4), pixels.slice(12, 16), ms]);
  const size = { width: 4, height: 2 };
  const half = { x: 2, y: 0, width: 2, height: 2 };
  const whole = { x: 0, y: 0, ...size };

  it('clears or keeps what an animated WebP drew before', async () => {
    const part = (area: typeof whole, ms: number, blends: boolean) => ({ area, ms, blends, picture: webpChunk('VP8L', [1, 2, 3]) });
    const file = animatedWebp(size, 0, [part(whole, 0, false), part(half, 50, false), part(half, 70, true), part(half, 80, false)]);
    // 第二格畫完要清掉。
    const flags = [...file.keys()].filter((at) => String.fromCharCode(...file.subarray(at, at + 4)) === 'ANMF').map((at) => at + 8 + 15);
    file[flags[1]!]! |= 1;
    expect(await ends(file, read(A, B, C, NONE))).toEqual([[A, A, 100], [A, B, 50], [A, C, 70], [A, NONE, 80]]);
  });

  it('blends half transparent pixels with what is below', async () => {
    const part = (blends: boolean) => ({ area: whole, ms: 40, blends, picture: webpChunk('VP8L', [1]) });
    const [, [mixed]] = await ends(animatedWebp(size, 0, [part(false), part(true)]), read(A, C)) as [unknown, [number[]]];
    expect(mixed).toEqual([127, 0, 128, 255]);
  });

  it('goes back to the picture before when an APNG asks for it, and skips the fallback picture', async () => {
    const packed = await packArea(new Uint8ClampedArray(32), 4, whole, 4);
    const small = await packArea(new Uint8ClampedArray(32), 4, half, 4);
    const frame = (area: typeof whole, content: Uint8Array) => ({ area, delay: [0, 1000] as const, blends: false, packed: content });
    const file = animatedPng(size, null, 2, [frame(whole, packed), frame(half, small), frame(half, small)]);
    const at = [...file.keys()].filter((from) => String.fromCharCode(...file.subarray(from, from + 4)) === 'fcTL').map((from) => from + 4);
    file[at[1]! + 24] = 2;
    file[at[2]! + 25] = 1;
    expect(inspectMoving(engine, file)).toMatchObject({ frames: 3, plays: 2, durationMs: 300 });
    expect(await ends(file, read(A, B, NONE))).toEqual([[A, A, 100], [A, B, 100], [A, A, 100]]);

    // 把第一格的 fcTL 拿掉，前面的 IDAT 就只是備用的圖片。
    const without = joinBytes([file.subarray(0, at[0]! - 8), file.subarray(at[0]! + 30)]);
    expect(inspectMoving(engine, without)).toMatchObject({ frames: 2 });
    expect(await ends(without, read(B, B))).toEqual([[NONE, B, 100], [NONE, B, 100]]);
  });

  it('knows each kind of file and says when one is broken', async () => {
    const still = webpFile([webpHeader(0x10, size), webpChunk('ALPH', [1]), webpChunk('VP8 ', [0, 0, 0, 0x9d, 1, 0x2a, 4, 0, 2, 0])]);
    expect(inspectMoving(engine, still)).toEqual({ kind: 'webp', lossy: true, ...size, frames: 1, durationMs: 0, plays: 1, transparent: true });
    expect(['GIF89a', 'RIFF1234WEBP', 'RIFF1234WAVE', 'JFIF'].map((text) => movingKind(new TextEncoder().encode(text)))).toEqual(['gif', 'webp', null, null]);
    expect(() => inspectMoving(engine, new TextEncoder().encode('RIFF1234WEBPVP8X') as Uint8Array<ArrayBuffer>)).toThrow('無法讀取這個 WebP，檔案可能損壞');
    expect(() => inspectMoving(engine, new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]))).toThrow('無法讀取這個 PNG，檔案可能損壞');
    expect(() => inspectMoving(engine, new Uint8Array(20))).toThrow('只能處理 GIF、WebP 與 PNG');
    const failing = async () => { throw new Error('decode'); };
    await expect(framesOf(animatedWebp(size, 0, [1, 2].map(() => ({ area: whole, ms: 50, blends: false, picture: webpChunk('VP8L', [1]) }))), failing)).rejects.toThrow('第 1 格無法讀取');
  });
});

describe('gifPlays', () => {
  it.each([0, 1, 2, 7])('reads %i', (plays) => {
    expect(gifPlays(gif([[picture(1), 5], [picture(9), 5]], plays))).toBe(plays);
  });
});

describe('withPlays', () => {
  const change = (bytes: Uint8Array<ArrayBuffer>, plays: number) => joinBytes(withPlays(bytes, plays));
  let source: Uint8Array<ArrayBuffer>;
  beforeAll(() => { source = gif([[picture(1), 5], [picture(9), 5]], 3); });

  it.each([0, 1, 2, 100])('makes a GIF play %i times and keeps every other byte', (plays) => {
    const changed = change(source, plays);
    expect(gifPlays(changed)).toBe(plays);
    expect(changed).toEqual(gif([[picture(1), 5], [picture(9), 5]], plays));
  });

  it('marks an old GIF as the version that can repeat', () => {
    const old = gif([[picture(1), 5], [picture(9), 5]], 1);
    old[4] = '7'.charCodeAt(0);
    expect(String.fromCharCode(...change(old, 0).subarray(0, 6))).toBe('GIF89a');
    expect(String.fromCharCode(...change(old, 1).subarray(0, 6))).toBe('GIF87a');
  });

  it('is not misled by a comment that looks like the setting', () => {
    const plain = gif([[picture(1), 5]], 1);
    const start = 13 + gifTableBytes(plain[10]!);
    const text = [...'NETSCAPE2.0'].map((letter) => letter.charCodeAt(0));
    const noted = joinBytes([plain.subarray(0, start), [0x21, 0xfe, 16, ...text, 3, 1, 9, 0, 0, 0], plain.subarray(start)]);
    expect(gifPlays(noted)).toBe(1);
    expect(change(change(noted, 5), 1)).toEqual(noted);
  });

  it.each(['webp', 'png'] as const)('changes only the number in %s', async (target) => {
    const { bytes } = await convert(source, target);
    for (const plays of [0, 1, 40]) {
      const changed = change(bytes, plays);
      expect(inspectMoving(engine, changed)).toEqual({ ...inspectMoving(engine, bytes), plays });
      expect(changed).toEqual((await convert(source, target, { plays })).bytes);
    }
    expect(change(change(bytes, 7), 3)).toEqual(bytes);
  });

  it('says so when a picture has no such setting', () => {
    expect(() => withPlays(webpFile([webpChunk('VP8L', [1, 2, 3, 4, 5, 6])]), 2)).toThrow('找不到重播次數');
  });
});

describe('frames that a browser without WebP cannot write itself', () => {
  /** 雜點多的畫面，顏色超過 256 種。 */
  const noisy = (seed: number) => picture(seed).map((value, at) => (at % 4 === 3 ? 255 : value / 2 + ((at * 7919 + seed * 31) ** 2 % 101))) as Uint8ClampedArray<ArrayBuffer>;
  const timing = { seconds: 1, plays: 0 };

  it('keeps every pixel when that fits, and reduces the colours when it does not', async () => {
    const frames = [noisy(1), noisy(5), noisy(9)];
    const whole = await encodeWebpFrames(engine, frames, SIZE, timing, 1e6);
    expect(inspectMoving(engine, whole)).toMatchObject({ kind: 'webp', ...SIZE, frames: 3, durationMs: 1000, plays: 0 });
    const small = await encodeWebpFrames(engine, frames, SIZE, timing, Math.round(whole.length * 0.6));
    expect(small.length).toBeLessThanOrEqual(whole.length * 0.6);
    expect(inspectMoving(engine, small).frames).toBe(3);
    await expect(encodeWebpFrames(engine, frames, SIZE, timing, 200)).rejects.toThrow('檔案超過上限');
  });

  it('writes an ordinary picture when there is only one frame', async () => {
    const file = await encodeWebpFrames(engine, [noisy(1)], SIZE, { seconds: 0, plays: 0 }, 1e6);
    expect(String.fromCharCode(...file.subarray(12, 16))).toBe('VP8L');
  });
});
