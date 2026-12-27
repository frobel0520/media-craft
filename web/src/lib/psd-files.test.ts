import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PsdRequest, PsdResponse } from '../workers/psd.worker';
import { openPsds } from './psd-files';

/** 每個檔名要回什麼。 */
let answers: Record<string, PsdResponse[]>;
let open = 0;

class FakeWorker {
  onmessage: ((event: { data: PsdResponse }) => void) | null = null;
  constructor() { open++; }
  postMessage(request: PsdRequest) {
    for (const data of answers[request.file.name]!) queueMicrotask(() => this.onmessage?.({ data }));
  }
  terminate() { open--; }
}

beforeEach(() => vi.stubGlobal('Worker', FakeWorker));
afterEach(() => vi.unstubAllGlobals());

const file = (name: string) => new File(['x'], name, { lastModified: 5 });
const result = (cmyk = false): PsdResponse => ({ result: { picture: new Blob(['p'], { type: 'image/png' }), cmyk } });

it('puts a picture in the place of every Photoshop file', async () => {
  answers = { 'poster.psd': [{ progress: 0.5 }, result()], 'huge.PSB': [result(true)] };
  const photo = file('photo.jpg');
  const seen: number[] = [];
  const { files, notes, problems } = await openPsds([file('poster.psd'), photo, file('huge.PSB')], (percent) => seen.push(percent));
  expect(files.map(({ name, type, lastModified }) => [name, type, lastModified])).toEqual([['poster.png', 'image/png', 5], ['photo.jpg', '', 5], ['huge.png', 'image/png', 5]]);
  expect(files[1]).toBe(photo);
  expect(notes).toEqual(['已把「poster.psd」、「huge.PSB」換成圖片，用的是圖層合併後的畫面。', '「huge.PSB」是印刷用的 CMYK，已換成螢幕的顏色。']);
  expect([problems, seen, open]).toEqual([[], [25], 0]);
});

it('says what is wrong with the others', async () => {
  answers = { 'a.psd': [{ problem: 'layers' }], 'b.psd': [{ problem: 'unknown' }], 'c.psd': [{ error: '讀不到內容，檔案可能損壞或太大。' }] };
  const { files, notes, problems } = await openPsds([file('a.psd'), file('b.psd'), file('c.psd')]);
  expect([files, notes, open]).toEqual([[], [], 0]);
  expect(problems).toEqual([
    '「a.psd」只存了圖層，沒有存合併後的畫面。在 Photoshop 存檔時勾選「最大化相容性」就能打開。',
    '「b.psd」不是 PSD，或檔案已經損壞。',
    '「c.psd」讀不到內容，檔案可能損壞或太大。',
  ]);
});
