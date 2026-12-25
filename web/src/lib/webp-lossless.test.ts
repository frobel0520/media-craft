import { readFile } from 'node:fs/promises';
import { beforeAll, expect, it, vi } from 'vitest';
import { MediaWasmEngine } from './wasm-client';
import { webpChunk, webpFile } from './webp-anim';
import { encodeFewColorsWebp, encodeLosslessWebp, mostlyRepeats, startScale } from './webp-lossless';

let engine: MediaWasmEngine;

beforeAll(async () => {
  const wasm = await readFile(new URL('../../public/wasm/media_wasm.wasm', import.meta.url));
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array(wasm)));
  engine = await MediaWasmEngine.load('core.wasm');
  vi.unstubAllGlobals();
});

const text = (file: Uint8Array, from: number) => String.fromCharCode(...file.subarray(from, from + 4));

/** 左右漸層加上一點雜點。 */
function picture(width: number, height: number): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let at = 0; at < width * height; at++) pixels.set([(at % width) * 2, (at / width) * 3, (at * 7919) % 23, 255], at * 4);
  return pixels;
}

/** 只有測試用得到的畫布：記下瀏覽器有沒有被叫來存檔。 */
function canvas(width: number, height: number, saved: Blob, pixels = picture) {
  const convertToBlob = vi.fn(async () => saved);
  const getImageData = () => ({ data: pixels(width, height) });
  return { width, height, convertToBlob, getContext: () => ({ getImageData }) } as unknown as OffscreenCanvas & { convertToBlob: typeof convertToBlob };
}

it('writes small pictures itself, with the size in the file', async () => {
  const small = canvas(100, 60, new Blob());
  const file = await encodeLosslessWebp(engine, small);
  expect([text(file, 0), text(file, 8), text(file, 12)]).toEqual(['RIFF', 'WEBP', 'VP8L']);
  const size = new DataView(file.buffer).getUint32(21, true);
  expect([(size & 0x3fff) + 1, ((size >> 14) & 0x3fff) + 1]).toEqual([100, 60]);
  expect(small.convertToBlob).not.toHaveBeenCalled();
});

it('leaves large pictures to the browser, as long as that is lossless too', async () => {
  // 這麼大的圖不看內容就交給瀏覽器，不必真的畫出來。
  const large = (saved: Blob) => canvas(4000, 3000, saved, () => new Uint8ClampedArray());
  const lossless = webpFile([webpChunk('ICCP', new Uint8Array(8)), webpChunk('VP8L', new Uint8Array([0x2f, 1, 2, 3]))]);
  const file = await encodeLosslessWebp(engine, large(new Blob([lossless], { type: 'image/webp' })));
  expect(file).toEqual(webpFile([webpChunk('VP8L', new Uint8Array([0x2f, 1, 2, 3]))]));

  const lossy = new Blob([webpFile([webpChunk('VP8 ', new Uint8Array(4))])], { type: 'image/webp' });
  for (const saved of [lossy, new Blob([new Uint8Array(4)], { type: 'image/png' })]) {
    await expect(encodeLosslessWebp(engine, large(saved))).rejects.toThrow('圖片太大');
  }
});

it('knows a screenshot from a photo', () => {
  expect(mostlyRepeats(picture(100, 60), 100)).toBe(false);
  // 每 10 個像素換一次顏色，每一列都不同。
  const flat = picture(100, 60).map((_, at) => (at % 4 === 3 ? 255 : Math.floor(at / 40) % 251)) as Uint8ClampedArray;
  expect(mostlyRepeats(flat, 100)).toBe(true);
});

it('starts from a smaller size only for large photos', () => {
  const flat = (area: number) => () => new Uint8ClampedArray(area * 4);
  const photo = () => picture(3000, 2000);
  expect(startScale({ width: 2000, height: 2000 }, () => { throw new Error('不必讀取像素'); })).toBe(1);
  expect(startScale({ width: 3000, height: 2000 }, flat(6_000_000))).toBe(1);
  expect(startScale({ width: 3000, height: 2000 }, photo)).toBeCloseTo(0.836, 3);
  expect(startScale({ width: 4000, height: 4000 }, flat(1))).toBeCloseTo(0.512, 3);
});

it('gets smaller with fewer colours', async () => {
  const size = { width: 120, height: 80 };
  const files = await Promise.all([256, 64, 16].map((colors) => encodeFewColorsWebp(engine, picture(120, 80), size, colors)));
  const sizes = files.map(({ length }) => length);
  expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
  expect(sizes[2]!).toBeLessThan(sizes[0]! / 1.5);
});

it('keeps the memory of a fresh engine apart', async () => {
  const other = await engine.fresh();
  expect(other.encodeWebp(picture(8, 8), 8)).toEqual(engine.encodeWebp(picture(8, 8), 8));
});
