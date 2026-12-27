import { inflateSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { joinBytes, PNG_SIGNATURE, u16 } from './png';
import { arrangePixels, readTiffPage } from './tiff-pages';
import { MediaWasmEngine, type TiffFile, type TiffPage } from './wasm-client';

/** 每個像素用一個數字代表。 */
const drawing = (numbers: number[]) => new Uint8ClampedArray(numbers.flatMap((value) => [value, 0, 0, 255]));
const numbersOf = (pixels: Uint8ClampedArray) => Array.from({ length: pixels.length / 4 }, (_, index) => pixels[index * 4]);

describe('arrangePixels', () => {
  // 1 2 3
  // 4 5 6
  it.each([
    [1, [3, 2], [1, 2, 3, 4, 5, 6]],
    [2, [3, 2], [3, 2, 1, 6, 5, 4]],
    [3, [3, 2], [6, 5, 4, 3, 2, 1]],
    [4, [3, 2], [4, 5, 6, 1, 2, 3]],
    [5, [2, 3], [1, 4, 2, 5, 3, 6]],
    [6, [2, 3], [4, 1, 5, 2, 6, 3]],
    [7, [2, 3], [6, 3, 5, 2, 4, 1]],
    [8, [2, 3], [3, 6, 2, 5, 1, 4]],
  ])('turns a picture stored with orientation %i', (orientation, [width, height], expected) => {
    const shown = arrangePixels(drawing([1, 2, 3, 4, 5, 6]), { width: 3, height: 2 }, orientation, 1000);
    expect([shown.width, shown.height, numbersOf(shown.pixels)]).toEqual([width, height, expected]);
  });

  it('makes a fax as tall as the paper it was on', () => {
    const tall = arrangePixels(drawing([1, 2, 3, 4]), { width: 2, height: 2 }, 1, 2082);
    expect([tall.width, tall.height, numbersOf(tall.pixels)]).toEqual([2, 4, [1, 2, 1, 2, 3, 4, 3, 4]]);
    const wide = arrangePixels(drawing([1, 2, 3, 4]), { width: 2, height: 2 }, 6, 500);
    expect([wide.width, wide.height, numbersOf(wide.pixels)]).toEqual([2, 4, [3, 1, 3, 1, 4, 2, 4, 2]]);
  });
});

const page = (change: Partial<TiffPage> = {}): TiffPage => (
  { width: 2, height: 1, orientation: 1, stretchPermille: 1000, profile: null, cmyk: false, inks: false, jpegs: 0, piece: [2, 1], ...change });
const fileOf = (jpeg: number[] | null = null): TiffFile => ({
  pages: [], pixels: () => drawing([7, 9]), jpeg: () => jpeg && Uint8Array.from(jpeg), close: vi.fn(),
});
const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
/** 這麼大的描述檔，JPEG 要分成兩段。 */
function profile(space: string, length = 66_000): Uint8Array<ArrayBuffer> {
  const data = Uint8Array.from({ length }, (_, index) => index % 251);
  data.set(new TextEncoder().encode(space), 16);
  data.set(new TextEncoder().encode('acsp'), 36);
  return data;
}

const noInks = async () => { throw new Error('not needed'); };

describe('readTiffPage', () => {
  it('keeps every pixel, and the colour profile next to them', async () => {
    const icc = profile('RGB ');
    const png = await readTiffPage(fileOf(), 0, page({ profile: [3, icc.length] }), joinBytes([[1, 2, 3], icc]), noInks);
    expect(png.type).toBe('image/png');
    const bytes = await bytesOf(png);
    expect(bytes.subarray(0, 8)).toEqual(PNG_SIGNATURE);
    expect(new TextDecoder('latin1').decode(bytes.subarray(37, 46))).toBe('iCCPICC\0\0');
    const length = new DataView(bytes.buffer).getUint32(33);
    expect(new Uint8Array(inflateSync(bytes.subarray(46, 41 + length)))).toEqual(icc);
  });

  it.each(['GRAY', 'CMYK'])('leaves out a %s profile, because the pixels are RGB by now', async (space) => {
    const png = await readTiffPage(fileOf(), 0, page({ profile: [0, 66_000] }), profile(space), noInks);
    expect(new TextDecoder('latin1').decode(await bytesOf(png))).not.toContain('iCCP');
  });

  it('converts inks with the usual print colours when the file has no profile', async () => {
    const inks = new Uint8ClampedArray([255, 0, 0, 0, 0, 0, 0, 0]);
    const loadInks = async () => new Uint8Array(await readFile(new URL('../../node_modules/pdfjs-dist/iccs/CGATS001Compat-v2-micro.icc', import.meta.url)));
    await readTiffPage({ ...fileOf(), pixels: () => inks }, 0, page({ inks: true, cmyk: true }), new Uint8Array(0), loadInks);
    expect([...inks]).toEqual([0, 174, 239, 255, 255, 255, 255, 255]);
  });

  it('takes out a page that is one whole JPEG as it is', async () => {
    const whole = page({ jpegs: 1 });
    const plain = await readTiffPage(fileOf([0xff, 0xd8, 1, 2, 3]), 0, whole, new Uint8Array(0), noInks);
    expect([plain.type, [...await bytesOf(plain)]]).toEqual(['image/jpeg', [0xff, 0xd8, 1, 2, 3]]);
    const icc = profile('RGB ');
    const coloured = await bytesOf(await readTiffPage(fileOf([0xff, 0xd8, 1, 2, 3]), 0, { ...whole, profile: [0, icc.length] }, icc, noInks));
    const part = (number: number, data: Uint8Array) => [[0xff, 0xe2], u16(data.length + 16), new TextEncoder().encode('ICC_PROFILE\0'), [number, 2], data];
    expect(coloured).toEqual(joinBytes([[0xff, 0xd8], ...part(1, icc.subarray(0, 65_000)), ...part(2, icc.subarray(65_000)), [1, 2, 3]]));
  });
});

it('opens a file with the engine, page by page', async () => {
  const wasm = await readFile(new URL('../../public/wasm/media_wasm.wasm', import.meta.url));
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array(wasm)));
  const engine = await MediaWasmEngine.load('core.wasm');
  vi.unstubAllGlobals();
  const word = (value: number) => [value & 255, value >> 8];
  const tag = (id: number, kind: number, value: number) => [...word(id), ...word(kind), 1, 0, 0, 0, ...word(value), 0, 0];
  // 兩個灰階像素，方向 6，接著一頁少見的壓縮方式。
  const directory = (packing: number, next: number) => [...word(8), ...tag(256, 3, 2), ...tag(257, 3, 1), ...tag(258, 3, 8), ...tag(259, 3, packing), ...tag(262, 3, 1), ...tag(273, 3, 8), ...tag(274, 3, 6), ...tag(279, 3, 2), ...word(next), 0, 0];
  const bytes = Uint8Array.from([0x49, 0x49, 42, 0, 10, 0, 0, 0, 40, 50, ...directory(1, 112), ...directory(34712, 0)]);
  const tiff = engine.openTiff(bytes);
  expect(tiff.pages).toEqual([page({ orientation: 6 }), { problem: 'packing' }]);
  expect([...tiff.pixels(0)]).toEqual([40, 40, 40, 255, 50, 50, 50, 255]);
  expect([...tiff.pixels(1)]).toEqual([]);
  expect(tiff.jpeg(0, 0)).toBeNull();
  tiff.close();
  expect(engine.openTiff(Uint8Array.from([1, 2, 3])).pages).toEqual([]);
  expect(engine.inspectImage(bytes)).toMatchObject({ format: 'tiff', width: 1, height: 2 });
});
