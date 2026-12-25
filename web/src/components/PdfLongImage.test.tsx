// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PdfLongImage } from './PdfLongImage';

const { openPdfPreview, readMargins, drawLong } = vi.hoisted(() => ({ openPdfPreview: vi.fn(), readMargins: vi.fn(), drawLong: vi.fn() }));
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));
vi.mock('../lib/pdf-trim', async (original) => ({ ...(await original<object>()), readMargins }));
vi.mock('../lib/pdf-long-image', async (original) => ({ ...(await original<object>()), drawLong }));

const saved: string[] = [];
const zipped: string[][] = [];
const revoked: string[] = [];
let looked: number[] = [];

beforeEach(() => {
  saved.length = zipped.length = revoked.length = 0;
  looked = [];
  openPdfPreview.mockImplementation(async (file: File) => ({
    pageCount: Number(/\d+/.exec(file.name)![0]), signed: false, close: () => undefined, thumbnail: async () => null,
    size: async () => ({ width: 595, height: 842 }),
    image: async (page: number, _: unknown, signal: AbortSignal) => {
      signal.throwIfAborted();
      looked.push(page);
      return { blob: new Blob(['page']), scale: 1 };
    },
  }));
  readMargins.mockResolvedValue({ left: 60, top: 60, right: 60, bottom: 60 });
  drawLong.mockImplementation(async ({ parts }: { parts: unknown[] }, { type }: { type: string }, _: unknown, onPage: () => void) => {
    parts.forEach(onPage);
    return new Blob(['long'], { type });
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.push(this.download); });
  let made = 0;
  URL.createObjectURL = () => `blob:${++made}`;
  URL.revokeObjectURL = (url) => { revoked.push(url); };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function openFile(name: string) {
  const { container } = render(<PdfLongImage wasmReady buildZip={async (files) => {
    zipped.push(files.map((file) => file.name));
    return new ArrayBuffer(0);
  }} />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], name)] } });
  await screen.findByRole('list', { name: 'PDF 頁面' });
}
const join = () => fireEvent.click(screen.getByRole('button', { name: '接成長圖' }));
const status = () => screen.getByRole('status').textContent;
const images = () => screen.queryAllByRole('img').map((image) => image.getAttribute('alt')).filter((alt) => alt?.startsWith('第'));

it('joins the chosen pages into one image and downloads it from the action bar', async () => {
  await openFile('notes4.pdf');
  readMargins.mockResolvedValueOnce(null);
  join();
  await waitFor(() => expect(status()).toMatch(/^完成，1,080 × 4,\d{3} px，4 B；略過 1 頁空白頁$/));
  expect(images()).toEqual(['第 2-4 頁']);
  expect(screen.getAllByRole('button', { name: /下載/ }).map((button) => button.textContent)).toEqual(['下載 JPEG']);
  fireEvent.click(screen.getByRole('button', { name: '下載 JPEG' }));
  expect(saved).toEqual(['notes4-long.jpg']);

  // 改設定後要重新接，舊的圖片收掉；白邊找過的頁不再找一次。
  const before = looked.length;
  fireEvent.change(screen.getByRole('combobox', { name: '圖片寬度' }), { target: { value: '720' } });
  expect(images()).toEqual([]);
  expect(revoked).toContain('blob:1');
  join();
  await waitFor(() => expect(status()).toMatch(/^完成，720 × /));
  expect(looked).toHaveLength(before);
});

it('splits a long document, with a download for each image and one for all', async () => {
  await openFile('book7.pdf');
  fireEvent.click(screen.getByRole('checkbox', { name: /裁掉四周的白邊/ }));
  fireEvent.change(screen.getByRole('combobox', { name: /一張接幾頁/ }), { target: { value: '3' } });
  fireEvent.change(screen.getByRole('combobox', { name: '輸出格式' }), { target: { value: 'image/png' } });
  join();
  await waitFor(() => expect(status()).toBe('完成，接成 3 張，合計 12 B'));
  expect(looked).toEqual([]);
  expect(images()).toEqual(['第 1-3 頁', '第 4-6 頁', '第 7 頁']);
  fireEvent.click(screen.getByRole('button', { name: '下載 book7-long-2.png' }));
  fireEvent.click(screen.getByRole('button', { name: '下載全部（ZIP）' }));
  await waitFor(() => expect(saved).toEqual(['book7-long-2.png', 'book7-long.zip']));
  expect(zipped).toEqual([['book7-long-1.png', 'book7-long-2.png', 'book7-long-3.png']]);
});

it('says why it failed and lets the user try again, or stop halfway', async () => {
  await openFile('book2.pdf');
  drawLong.mockRejectedValueOnce(new Error('這個裝置畫不出這麼長的圖片，請減少每張的頁數'));
  join();
  expect((await screen.findByRole('alert')).textContent).toContain('請減少每張的頁數');

  let finish = () => undefined as void;
  readMargins.mockReset();
  drawLong.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(new Blob(['late'])); }));
  join();
  await waitFor(() => expect(drawLong).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  finish();
  await waitFor(() => expect(status()).toBe('已取消'));
  expect(images()).toEqual([]);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '接成長圖' }).disabled).toBe(false);
});
