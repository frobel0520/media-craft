import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TiffRequest, TiffResponse } from '../workers/tiff.worker';
import { openTiffs } from './tiff-files';

vi.mock('./wasm-url', () => ({ currentWasmUrl: () => 'core.wasm' }));

/** 每個檔名要回什麼。 */
let answers: Record<string, TiffResponse[]>;
let asked: TiffRequest[];
let open: number;

class FakeWorker {
  onmessage: ((event: { data: TiffResponse }) => void) | null = null;
  constructor() { open++; }
  postMessage(request: TiffRequest) {
    asked.push(request);
    for (const data of answers[request.file.name]!) queueMicrotask(() => this.onmessage?.({ data }));
  }
  terminate() { open--; }
}

beforeEach(() => {
  [answers, asked, open] = [{}, [], 0];
  vi.stubGlobal('Worker', FakeWorker);
});
afterEach(() => vi.unstubAllGlobals());

const file = (name: string) => new File(['x'], name, { lastModified: 5 });
const png = new Blob(['p'], { type: 'image/png' });
const jpeg = new Blob(['j'], { type: 'image/jpeg' });
const result = (pages: Array<Blob | 'damaged' | 'colours'>, { pageCount = pages.length, cmyk = false } = {}): TiffResponse[] => [{ progress: 1 }, { result: { pages, pageCount, cmyk } }];

it('makes one picture per page and keeps the order', async () => {
  answers = { 'a.tif': result([png]), 'scan.TIFF': result(Array.from({ length: 10 }, () => png), { cmyk: true }), 'b.tif': result([jpeg]) };
  const seen: number[] = [];
  const photo = file('photo.jpg');
  const { files, notes, problems } = await openTiffs([file('a.tif'), photo, file('scan.TIFF'), file('b.tif')], true, (percent) => seen.push(percent));
  expect(files.map(({ name }) => name)).toEqual(['a.png', 'photo.jpg', ...Array.from({ length: 10 }, (_, index) => `scan-${String(index + 1).padStart(2, '0')}.png`), 'b.jpg']);
  expect(files[1]).toBe(photo);
  expect([files[0]!.type, files[0]!.lastModified]).toEqual(['image/png', 5]);
  expect(notes).toEqual(['已把「a.tif」、「b.tif」換成網頁能處理的圖片。', '「scan.TIFF」有 10 頁，一頁換成一張圖片。', '「scan.TIFF」是印刷用的 CMYK，顏色和印出來的會有些不同。']);
  expect(problems).toEqual([]);
  expect(seen).toEqual([33, 66, 100]);
  expect(open).toBe(0);
});

it('uses the first page in tools that take one picture', async () => {
  answers = { 'scan.tif': result([png], { pageCount: 3 }) };
  const { files, notes } = await openTiffs([file('scan.tif')], false);
  expect(asked[0]!.firstOnly).toBe(true);
  expect(files.map(({ name }) => name)).toEqual(['scan.png']);
  expect(notes).toEqual(['「scan.tif」有 3 頁，這裡只用第 1 頁。']);
});

it('explains what could not be read and carries on with the rest', async () => {
  answers = { 'a.tif': result(['colours']), 'b.tif': result([png, 'damaged', png]), 'c.tif': result([]), 'd.tif': [{ error: '讀不到內容，檔案可能損壞或太大。' }] };
  const { files, notes, problems } = await openTiffs(Object.keys(answers).map(file), true);
  expect(files.map(({ name }) => name)).toEqual(['b-1.png', 'b-3.png']);
  expect(notes).toEqual(['「b.tif」有 3 頁，一頁換成一張圖片。']);
  expect(problems).toEqual([
    '「a.tif」用了少見的色彩格式，打不開。可以在原本的軟體改成 RGB 的 8 或 16 位元再存一次。',
    '「b.tif」的第 2 頁內容不完整，打不開。',
    '「c.tif」不是 TIFF，或檔案已經損壞。',
    '「d.tif」讀不到內容，檔案可能損壞或太大。',
  ]);
  expect(open).toBe(0);
});
