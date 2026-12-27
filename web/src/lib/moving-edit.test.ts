import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { decodePng } from '../test/decode-png';
import type { GifEdit } from './gif-edit';
import type { GifLayer } from './gif-layers';
import { convertMoving } from './moving-convert';
import { cover, editedFrames, editedSize, playPlan, retimed } from './moving-edit';
import { inspectMoving, movingFrames, type ReadPicture } from './moving-image';
import { writeMoving } from './moving-write';
import { UPRIGHT, type Turn } from './turn';
import { MediaWasmEngine } from './wasm-client';

const SIZE = { width: 23, height: 14 };
const AS_IS: GifEdit = { area: null, turn: UPRIGHT, frames: null, order: 'forward', speed: 1, layers: [] };
let engine: MediaWasmEngine;
/** 同樣的畫面，一份是 GIF，一份是 APNG。 */
let gif: Uint8Array<ArrayBuffer>;
let png: Uint8Array<ArrayBuffer>;

const readPng: ReadPicture = async (file) => decodePng(new Uint8Array(await file.arrayBuffer())).frames[0]!;

beforeAll(async () => {
  vi.stubGlobal('fetch', async () => new Response(await readFile('public/wasm/media_wasm.wasm')));
  engine = await MediaWasmEngine.load('core.wasm');
  engine.beginGif(SIZE.width, SIZE.height, { background: null, dither: false, plays: 3 });
  for (let frame = 0; frame < 11; frame++) {
    const pixels = new Uint8Array(SIZE.width * SIZE.height * 4);
    for (let y = 0, at = 0; y < SIZE.height; y++) {
      // 每個位置的顏色都不同，方向錯了一定看得出來；右上角是透明的。
      for (let x = 0; x < SIZE.width; x++, at += 4) if (x < 18 || y > 3) pixels.set([(x >> 1) * 20, (y >> 1) * 30, frame * 20, 255], at);
    }
    engine.addGifFrame(pixels, 4 + frame);
  }
  gif = engine.finishGif() as Uint8Array<ArrayBuffer>;
  png = (await convertMoving(engine, gif, { target: 'png', quality: 'exact', plays: null, background: null }, () => {})).bytes;
});
afterAll(() => vi.unstubAllGlobals());

async function framesOf(source: Uint8Array<ArrayBuffer>, edit: GifEdit) {
  const found: Array<{ pixels: number[]; ms: number; count: number }> = [];
  for await (const { pixels, ms, count } of editedFrames(engine, source, edit, readPng)) found.push({ pixels: [...pixels], ms, count });
  return found;
}

describe('editedFrames', () => {
  const area = { x: 3, y: 2, width: 17, height: 9 };
  const turns: Turn[] = ([0, 90, 180, 270] as const).flatMap((rotation) => [false, true].flatMap((flipH) => [false, true].map((flipV) => ({ rotation, flipH, flipV }))));

  it('turns and crops an APNG exactly like the same GIF', async () => {
    for (const turn of turns) {
      for (const some of [null, area]) {
        const edit: GifEdit = { ...AS_IS, area: some, turn, frames: { first: 2, end: 4 } };
        const frames = await framesOf(png, edit);
        expect(frames).toEqual(await framesOf(gif, edit));
        const { width, height } = editedSize(SIZE, edit);
        expect(frames[0]!.pixels).toHaveLength(width * height * 4);
      }
    }
  });

  it('plays in any order, for any part, at any speed', async () => {
    for (const order of ['forward', 'backward', 'both'] as const) {
      for (const frames of [null, { first: 0, end: 1 }, { first: 3, end: 9 }, { first: 5, end: 7 }]) {
        for (const speed of [1, 0.5]) {
          const edit: GifEdit = { ...AS_IS, order, frames, speed };
          expect(await framesOf(png, edit)).toEqual(await framesOf(gif, edit));
        }
      }
    }
  });

  it('draws the covers on the frames that show them', async () => {
    const pixels = new Uint8Array(6 * 4 * 4).map((_, at) => (at % 4 === 3 ? 255 : at * 2));
    const layers: GifLayer[] = [
      { area: { x: 1, y: 1, width: 9, height: 7 }, first: 0, end: 6, cover: { columns: 2, rows: 3 } },
      { area: { x: 5, y: 3, width: 6, height: 4 }, first: 4, end: 11, cover: { pixels } },
    ];
    for (const order of ['forward', 'both'] as const) {
      const edit: GifEdit = { ...AS_IS, order, layers };
      expect(await framesOf(png, edit)).toEqual(await framesOf(gif, edit));
    }
  });
});

describe('playPlan', () => {
  it('keeps the total time and leaves out frames browsers would slow down', () => {
    const times = Array<number>(12).fill(17);
    expect(playPlan(times, AS_IS)).toEqual(times.map((ms, index) => ({ index, ms })));
    const fast = playPlan(times, { ...AS_IS, speed: 3 });
    expect(fast.length).toBeLessThan(12);
    expect(fast.every(({ ms }) => ms > 10)).toBe(true);
    expect(fast.reduce((sum, { ms }) => sum + ms, 0)).toBe(68);
    expect(playPlan([17], { ...AS_IS, speed: 3 })).toEqual([{ index: 0, ms: 11 }]);
  });
});

it('mixes see-through colours by how much of them shows', () => {
  const pixels = Uint8ClampedArray.of(200, 0, 0, 255, 0, 100, 0, 85, 10, 10, 10, 0, 90, 90, 90, 0);
  cover(pixels, 2, { area: { x: 0, y: 0, width: 2, height: 1 }, cover: { columns: 1, rows: 1 } });
  expect([...pixels]).toEqual([150, 25, 0, 170, 150, 25, 0, 170, 10, 10, 10, 0, 90, 90, 90, 0]);
  cover(pixels, 2, { area: { x: 0, y: 1, width: 2, height: 1 }, cover: { columns: 1, rows: 1 } });
  expect([...pixels.subarray(8)]).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
});

describe('retimed', () => {
  const change = { ...AS_IS, speed: 0.5, frames: { first: 0, end: 7 } };

  it('changes only the times of an APNG', async () => {
    const bytes = retimed(png, 'png', change)!;
    expect(inspectMoving(engine, bytes)).toMatchObject({ frames: 7, plays: 3, durationMs: 980 });
    // 每個區塊都要驗證得過，順序也要對。
    expect(decodePng(bytes).frames).toHaveLength(7);
    const frames = [];
    for await (const { pixels, ms } of movingFrames(engine, bytes, readPng)) frames.push({ pixels: [...pixels], ms, count: 7 });
    expect(frames).toEqual(await framesOf(gif, change));
  });

  it('changes only the times of a WebP', async () => {
    const webp = await writeMoving(engine, { target: 'webp', quality: null, size: SIZE, plays: 3 }, 11, () => movingFrames(engine, gif), () => {});
    const bytes = retimed(webp, 'webp', change)!;
    expect(inspectMoving(engine, bytes)).toMatchObject({ kind: 'webp', frames: 7, plays: 3, durationMs: 980, ...SIZE });
    expect(bytes.length).toBeLessThan(webp.length);
    expect(retimed(webp, 'webp', AS_IS)).toEqual(webp);
  });

  it('gives up when the pictures have to change', () => {
    for (const more of [{ order: 'both' }, { frames: { first: 1, end: 7 } }, { frames: { first: 0, end: 1 } }, { area: { x: 0, y: 0, width: 5, height: 5 } }, { turn: { ...UPRIGHT, flipH: true } }, { speed: 9 }] as const) {
      expect(retimed(png, 'png', { ...AS_IS, ...more })).toBeNull();
    }
  });
});
