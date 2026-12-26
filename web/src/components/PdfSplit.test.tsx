// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PdfOutline, PdfOutlineRequest, PdfSplitRequest, PdfSplitResponse } from '../lib/pdf-limits';
import { formatPdfPart } from '../lib/pdf-range';
import { PdfSplit } from './PdfSplit';

const openPdfPreview = vi.hoisted(() => vi.fn());
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));

const requests: string[] = [];
const saved: string[] = [];
const zipped: string[][] = [];
let terminated = 0;
let bookmarks: PdfOutline['bookmarks'] = [];
let answer: (request: PdfSplitRequest) => PdfSplitResponse | null;

beforeEach(() => {
  requests.length = saved.length = zipped.length = terminated = 0;
  answer = ({ parts }) => ({ ok: true, buffers: parts.map(() => new ArrayBuffer(1000)) });
  openPdfPreview.mockImplementation(async (file: File) => ({
    pageCount: Number(/\d+/.exec(file.name)![0]), hasForm: file.name.startsWith('form'),
    thumbnail: async () => null, close: () => undefined,
  }));
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: unknown }) => void;
    postMessage(request: PdfSplitRequest | PdfOutlineRequest) {
      if (request.type === 'read-outline') return queueMicrotask(() => this.onmessage?.({ data: { ok: true, bookmarks, shown: false } }));
      requests.push(request.parts.map(formatPdfPart).join(','));
      const data = answer(request);
      if (data) queueMicrotask(() => this.onmessage?.({ data }));
    }
    terminate() { terminated++; }
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.push(this.download); });
  URL.createObjectURL = () => 'blob:result';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openFile(name: string) {
  const { container } = render(<PdfSplit wasmReady buildZip={async (files) => {
    zipped.push(files.map((file) => file.name));
    return new ArrayBuffer(0);
  }} />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], name)] } });
  await screen.findByRole('status');
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const status = () => screen.getByRole('status').textContent;
const splitButton = () => screen.getByRole<HTMLButtonElement>('button', { name: '拆開' });
const chooseCuts = () => fireEvent.click(screen.getByRole('radio', { name: /自己選/ }));
const ranges = () => screen.getByRole<HTMLInputElement>('textbox', { name: /每一份的頁碼/ });

it('splits every few pages and downloads one file or all of them', async () => {
  await openFile('book12.pdf');
  await waitFor(() => expect(status()).toBe('會拆成 12 份'));
  fireEvent.change(screen.getByRole('spinbutton', { name: '每份幾頁' }), { target: { value: '5' } });
  expect(screen.getByText('共 3 份，最後一份 2 頁')).toBeTruthy();
  fireEvent.click(splitButton());
  await waitFor(() => expect(status()).toMatch(/^完成 3 份/));
  expect(requests).toEqual(['1-5,6-10,11-12']);
  click('下載 book12-p06-10.pdf');
  click('下載全部（ZIP）');
  await waitFor(() => expect(saved).toEqual(['book12-p06-10.pdf', 'book12-split.zip']));
  expect(zipped).toEqual([['book12-p01-05.pdf', 'book12-p06-10.pdf', 'book12-p11-12.pdf']]);
  // 改設定後要重新拆。
  fireEvent.change(screen.getByRole('spinbutton', { name: '每份幾頁' }), { target: { value: '6' } });
  expect(screen.queryByRole('button', { name: /下載/ })).toBeNull();
});

it('lets the thumbnails and the typed ranges change the same cuts', async () => {
  await openFile('book8.pdf');
  chooseCuts();
  expect(ranges().value).toBe('1-8');
  expect(splitButton().disabled).toBe(true);
  expect(status()).toMatch(/還沒有分開/);
  click('從第 4 頁分開');
  click('從第 7 頁分開');
  expect(ranges().value).toBe('1-3,4-6,7-8');
  click('第 4 頁和前一頁合在一起');
  expect(ranges().value).toBe('1-6,7-8');

  fireEvent.change(ranges(), { target: { value: '1-3，5-8' } });
  expect(screen.getByText('第 4 頁不在任何一份裡，不會輸出。')).toBeTruthy();
  fireEvent.change(ranges(), { target: { value: '1-3,' } });
  expect(splitButton().disabled).toBe(true);
  expect(status()).toMatch(/頁碼格式不正確/);
  fireEvent.change(ranges(), { target: { value: '2-3' } });
  fireEvent.click(splitButton());
  click(await waitFor(() => screen.getByRole('button', { name: '下載 PDF' })).then(() => '下載 PDF'));
  expect(saved).toEqual(['book8-p2-3.pdf']);
});

it('explains why a file cannot be split and warns about form fields', async () => {
  const { container } = render(<PdfSplit wasmReady buildZip={async () => new ArrayBuffer(0)} />);
  const add = (name: string) => fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], name)] } });
  add('one1.pdf');
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('one1.pdf 只有一頁，不用拆開'));
  add('form3.pdf');
  expect(await screen.findByText(/form3.pdf 有可以填寫的欄位/)).toBeTruthy();
  // 份數有上限，所以很長的文件每份至少要有幾頁。
  add('long1000.pdf');
  await waitFor(() => expect(status()).toBe('會拆成 334 份'));
  add('short4.pdf');
  await waitFor(() => expect(status()).toBe('會拆成 4 份'));
});

it('can be cancelled and shows what went wrong', async () => {
  answer = () => null;
  await openFile('book3.pdf');
  fireEvent.click(splitButton());
  click('取消');
  expect([status(), terminated]).toEqual(['已取消', 1]);
  answer = () => ({ ok: false, error: 'book3.pdf：拆開後合計超過 256 MB' });
  fireEvent.click(splitButton());
  await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/256 MB/));
});

it('makes one file per chapter, named after its bookmark', async () => {
  const mark = (title: string, page: number, level = 0) => ({ title, page, level, open: true, view: [] });
  bookmarks = [mark('第一章: 緒論', 1), mark('1.1', 2, 1), mark('第二章', 4)];
  await openFile('book6.pdf');
  fireEvent.click(screen.getByRole('radio', { name: /依書籤/ }));
  await waitFor(() => expect(status()).toBe('會拆成 3 份'));
  fireEvent.click(splitButton());
  await waitFor(() => expect(status()).toMatch(/^完成 3 份/));
  expect(requests).toEqual(['1,2-4,5-6']);
  expect(screen.getAllByRole('button', { name: /^下載 book6/ }).map((each) => each.getAttribute('aria-label'))).toEqual(['下載 book6-01.pdf', '下載 book6-02 第一章- 緒論.pdf', '下載 book6-03 第二章.pdf']);
  fireEvent.change(screen.getByRole('combobox', { name: /分到第幾層/ }), { target: { value: '1' } });
  expect(status()).toBe('會拆成 4 份');
  bookmarks = [];
});

it('points to the bookmark tool when the file has none', async () => {
  await openFile('plain6.pdf');
  fireEvent.click(screen.getByRole('radio', { name: /依書籤/ }));
  await waitFor(() => expect(status()).toBe('這份 PDF 沒有書籤，可以先用「PDF 加書籤」'));
  expect(splitButton().disabled).toBe(true);
});
