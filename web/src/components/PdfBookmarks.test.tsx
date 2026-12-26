// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Letter } from '../lib/page-marks';
import type { Bookmark } from '../lib/pdf-bookmarks';
import type { PdfEditRequest, PdfOutlineRequest } from '../lib/pdf-limits';
import { PdfBookmarks } from './PdfBookmarks';

const { openPdfPreview, saveFile } = vi.hoisted(() => ({ openPdfPreview: vi.fn(), saveFile: vi.fn() }));
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));
vi.mock('../lib/save-file', () => ({ saveFile }));

const LINES: Array<Array<[text: string, y: number, size: number]>> = [
  [['第一章 緒論', 100, 20], ['本研究以問卷調查的方式蒐集資料', 140, 10], ['並且整理受訪者的看法', 156, 10]],
  [['1.1 背景', 90, 15], ['這一頁說明研究的背景與動機', 130, 10]],
  [['第二章 文獻', 100, 20], ['相關的研究可以分成兩類', 140, 10]],
];
const letters = (page: number): Letter[] => LINES[page]!.flatMap(([text, y, size]) => Array.from(text).map((letter, index) => (
  { text: letter, x: 80 + index * size, y, width: size, size, angle: 0, starts: index === 0, look: { font: { name: 'Arial' }, color: '#000000', outlined: false } }
)));

let bookmarks: Bookmark[] = [];
const sent: Array<Extract<PdfEditRequest, { type: 'bookmarks' }>> = [];
beforeEach(() => {
  bookmarks = [];
  sent.length = 0;
  openPdfPreview.mockImplementation(async () => ({
    pageCount: 3, signed: false, hasForm: false, close: () => undefined, size: async () => ({ width: 595, height: 842 }),
    image: async () => ({ blob: new Blob(['png']), width: 1190, height: 1684, scale: 2 }),
    pieces: async (page: number) => LINES[page]!.map(([text, y, size]) => ({ text, x: 80, y, width: text.length * size, size, angle: 0 })),
    marks: async (page: number) => ({ letters: letters(page), across: [], down: [], shapes: [] }),
  }));
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: unknown }) => void;
    postMessage(request: PdfOutlineRequest | Extract<PdfEditRequest, { type: 'bookmarks' }>) {
      if (request.type === 'bookmarks') sent.push(request);
      queueMicrotask(() => this.onmessage?.({ data: request.type === 'read-outline' ? { ok: true, bookmarks, shown: false } : { ok: true, buffer: new ArrayBuffer(1), pageCount: 3 } }));
    }
    terminate() {}
  });
  URL.createObjectURL = () => 'blob:page';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  openPdfPreview.mockReset();
  saveFile.mockReset();
});

async function openFile() {
  const { container } = render(<PdfBookmarks />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], '論文.pdf')] } });
  await screen.findByRole('button', { name: '自動找標題' });
}
const status = () => screen.getByRole('status', { name: '' }).textContent;
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const list = () => [...screen.getByRole('list', { name: '書籤' }).querySelectorAll('li')].map((item) => item.querySelector('input')?.value ?? item.textContent);
async function download() {
  click('下載 PDF');
  await waitFor(() => expect(saveFile).toHaveBeenCalled());
  return sent.at(-1)!;
}

it('finds the headings, lets them be changed, and writes exactly that', async () => {
  await openFile();
  expect(button('下載 PDF').disabled).toBe(true);
  click('自動找標題');
  await waitFor(() => expect(list()).toEqual(['第一章 緒論第 1 頁', '1.1 背景第 2 頁', '第二章 文獻第 3 頁']));
  click(/^1\.1 背景/);
  const title = screen.getByRole('textbox', { name: '書籤名稱' });
  fireEvent.change(title, { target: { value: '1.1 研究' } });
  fireEvent.change(title, { target: { value: '1.1 研究背景' } });
  click('往外一層');
  click('上移');
  expect(list()).toEqual(['1.1 研究背景', '第一章 緒論第 1 頁', '第二章 文獻第 3 頁']);
  // 連續打字只算一步。
  click('復原');
  click('復原');
  click('復原');
  expect(list()[1]).toBe('1.1 背景');
  click('刪除');
  const { rows, show } = await download();
  expect(rows.map(({ title: name, level, page }) => [name, level, page])).toEqual([['第一章 緒論', 0, 0], ['第二章 文獻', 0, 2]]);
  expect(show).toBe(true);
  expect(saveFile.mock.calls[0]![0].name).toBe('論文-bookmarks.pdf');
});

it('starts from the bookmarks in the file and adds the line that was clicked', async () => {
  bookmarks = [{ title: '原本的', level: 0, open: true, page: 0, view: ['Fit'] }, { title: '網站', level: 0, open: true, page: null, view: [], uri: 'https://example.com/' }];
  await openFile();
  expect(list()).toEqual(['原本的第 1 頁', '網站網站']);
  fireEvent.click(button('下一頁'));
  fireEvent.click(await screen.findByRole('button', { name: '把「1.1 背景」加成書籤' }));
  expect(list()).toEqual(['原本的第 1 頁', '1.1 背景', '網站網站']);
  fireEvent.change(screen.getByRole('spinbutton', { name: '第幾頁' }), { target: { value: '3' } });
  click(/^網站/);
  expect(screen.getByText('打開網站：https://example.com/')).toBeTruthy();
  const { rows } = await download();
  expect(rows.map(({ title, page, origin, top }) => ({ title, page, origin, top }))).toEqual([
    { title: '原本的', page: 0, origin: 0, top: undefined }, { title: '1.1 背景', page: 2, origin: undefined, top: undefined }, { title: '網站', page: null, origin: 1, top: undefined },
  ]);
});

it('uses a pasted table of contents once the first page is right', async () => {
  await openFile();
  fireEvent.change(screen.getByRole('textbox', { name: /目錄內容/ }), { target: { value: '第一章 緒論 …… 1\n  1.1 背景 …… 2\n第二章 文獻 …… 3' } });
  fireEvent.change(screen.getByRole('spinbutton', { name: /目錄的第 1 頁/ }), { target: { value: '2' } });
  expect(screen.getByRole('alert').textContent).toMatch(/有 1 行的頁碼超出這份 PDF/);
  expect(button('用這份目錄').disabled).toBe(true);
  fireEvent.change(screen.getByRole('spinbutton', { name: /目錄的第 1 頁/ }), { target: { value: '1' } });
  click('用這份目錄');
  expect(list()).toEqual(['第一章 緒論第 1 頁', '1.1 背景第 2 頁', '第二章 文獻第 3 頁']);
  fireEvent.click(screen.getByRole('checkbox', { name: '打開檔案時顯示書籤' }));
  expect((await download()).show).toBe(false);
});

it('says so when there is nothing to find', async () => {
  LINES.forEach((lines) => lines.splice(0, 1));
  await openFile();
  click('自動找標題');
  await waitFor(() => expect(status()).toMatch(/^找不到標題/));
});
