// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PageImageOptions } from '../lib/pdf-page-image';
import { PdfToImages } from './PdfToImages';

const openPdfPreview = vi.hoisted(() => vi.fn());
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));
vi.mock('../lib/pdf-limits', async (original) => ({ ...(await original<object>()), PDF_TO_IMAGE_MAX_OUTPUT_BYTES: 10 }));

const drawn: Array<[page: number, options: PageImageOptions]> = [];
const saved: string[] = [];
const zipped: string[][] = [];
let image: (page: number, signal: AbortSignal) => Promise<unknown>;

beforeEach(() => {
  drawn.length = saved.length = zipped.length = 0;
  image = async () => ({ blob: new Blob(['x']), width: 10, height: 20, reduced: false });
  openPdfPreview.mockImplementation(async (file: File) => ({
    pageCount: Number(/\d+/.exec(file.name)![0]),
    thumbnail: async () => null,
    image: (page: number, options: PageImageOptions, signal: AbortSignal) => {
      drawn.push([page, options]);
      return image(page, signal);
    },
    close: () => undefined,
  }));
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) {
    saved.push(this.download);
  });
  URL.createObjectURL = () => 'blob:result';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function openFile(name: string) {
  const { container } = render(<PdfToImages wasmReady buildZip={async (files) => {
    zipped.push(files.map((file) => file.name));
    return new ArrayBuffer(0);
  }} />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], name)] } });
  await screen.findByRole('list', { name: 'PDF 頁面' });
}
const range = () => screen.getByRole<HTMLInputElement>('textbox', { name: /要轉的頁碼/ });
const convert = () => fireEvent.click(screen.getByRole('button', { name: '轉成圖片' }));
const status = () => screen.getByRole('status').textContent;

it('keeps the typed pages and the checked thumbnails in step, and converts exactly those', async () => {
  await openFile('book12.pdf');
  // 開檔時要求畫出註解與表單內容。
  expect(openPdfPreview).toHaveBeenCalledWith(expect.any(File), true);
  expect(range().value).toBe('1-12');
  fireEvent.change(range(), { target: { value: '11,2-3' } });
  fireEvent.click(screen.getByRole('checkbox', { name: '第 5 頁' }));
  expect(range().value).toBe('2-3,5,11');
  fireEvent.click(screen.getByRole('checkbox', { name: '第 2 頁' }));
  fireEvent.change(screen.getByRole('combobox', { name: /解析度/ }), { target: { value: '300' } });

  convert();
  await waitFor(() => expect(status()).toMatch(/^完成 3 頁/));
  expect(drawn).toEqual([2, 4, 10].map((page) => [page, { type: 'image/jpeg', dpi: 300, quality: 0.9 }]));
  fireEvent.click(screen.getByRole('button', { name: '下載全部（ZIP）' }));
  await waitFor(() => expect(saved).toEqual(['book12-images.zip']));
  expect(zipped).toEqual([['book12-p03.jpg', 'book12-p05.jpg', 'book12-p11.jpg']]);
  // 改設定後要重新轉換。
  fireEvent.change(screen.getByRole('combobox', { name: /圖片格式/ }), { target: { value: 'image/png' } });
  expect(screen.queryByRole('button', { name: /下載/ })).toBeNull();
});

it('explains an unfinished page range instead of converting the wrong pages', async () => {
  await openFile('book3.pdf');
  fireEvent.change(range(), { target: { value: '1-9' } });
  expect(screen.getByText('頁碼必須在 1–3 之間，且範圍須由小到大')).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '轉成圖片' }).disabled).toBe(true);
});

it('keeps finished pages when one fails, some shrink, or the user stops', async () => {
  await openFile('book3.pdf');
  image = async (page) => {
    if (page === 1) throw new Error('broken');
    return { blob: new Blob(['x']), width: 10, height: 20, reduced: page === 2 };
  };
  convert();
  await waitFor(() => expect(status()).toMatch(/^完成 2 頁.*其中 1 頁.*已縮小/));
  expect(screen.getByRole('alert').textContent).toMatch(/第 2 頁無法轉換/);

  image = (page, signal) => new Promise((resolve, reject) => {
    if (page === 0) resolve({ blob: new Blob(['x']), width: 10, height: 20, reduced: false });
    else signal.addEventListener('abort', () => reject(new Error('cancelled')));
  });
  convert();
  await waitFor(() => expect(status()).toMatch(/2／3/));
  fireEvent.click(screen.getByRole('button', { name: '中止' }));
  await waitFor(() => expect(status()).toMatch(/^已中止，完成 1 頁/));
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '下載圖片' }));
  expect(saved).toEqual(['book3-p1.jpg']);
});

it('says which pages failed and where it stopped when both happen', async () => {
  await openFile('book5.pdf');
  image = async (page) => {
    if (page === 0) throw new Error('broken');
    return { blob: new Blob(['123456']), width: 10, height: 20, reduced: false };
  };
  convert();
  await waitFor(() => expect(status()).toMatch(/^完成 2 頁/));
  expect(screen.getByRole('alert').textContent).toMatch(/先停在第 3 頁.*第 1 頁無法轉換/);
});
