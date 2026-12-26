// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Letter, PageContent } from '../lib/page-marks';
import { PdfWord } from './PdfWord';

const { openPdfPreview, buildDocx } = vi.hoisted(() => ({ openPdfPreview: vi.fn(), buildDocx: vi.fn() }));
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));
vi.mock('../lib/docx', async (original) => ({ ...await original<typeof import('../lib/docx')>(), buildDocx }));

const write = (text: string, y: number, x = 80, size = 10, name = 'Arial'): Letter[] => Array.from(text).map((letter, index) => (
  { text: letter, x: x + index * size, y, width: size, size, angle: 0, starts: index === 0, look: { font: { name }, color: '#000000', outlined: false } }
));
const page = (letters: Letter[][], shapes: PageContent['shapes'] = []): PageContent => ({ letters: letters.flat(), across: [], down: [], shapes });
const photo: PageContent['shapes'][number] = { kind: 'image', left: 100, top: 200, right: 300, bottom: 300, color: null, pixels: 400 };
const report = page([write('季度報告', 100, 80, 18), write('這一季的訂單比去年多', 140), write('圖片後面的說明', 340)], [photo]);

const saved: string[] = [];
const figure = vi.fn();
let pages: PageContent[] = [];
let more = {};
beforeEach(() => {
  saved.length = 0;
  pages = [report, page([write('第二頁的內容', 100)])];
  more = {};
  figure.mockReset().mockImplementation(async () => new Blob(['png'], { type: 'image/png' }));
  openPdfPreview.mockReset().mockImplementation(async () => ({
    pageCount: pages.length, signed: false, hasForm: false, close: () => undefined, thumbnail: async () => null, size: async () => ({ width: 595, height: 842 }),
    marks: async (at: number) => pages[at]!, links: async () => [], figure, ...more,
  }));
  buildDocx.mockReset().mockResolvedValue(new Blob(['docx']));
  let count = 0;
  URL.createObjectURL = () => `blob:${++count}`;
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.push(this.download); });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const status = () => screen.getByRole('status').textContent;
async function openFile() {
  const view = render(<PdfWord />);
  fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], '季報.pdf')] } });
  await waitFor(() => expect(status()).toMatch(/可以下載/));
  return view;
}
const preview = () => screen.getByRole('region', { name: 'Word 內容預覽' });

it('shows the first page as it will look and saves the whole document', async () => {
  await openFile();
  // 看得出粗體與襯線要靠字型的名稱。
  expect(openPdfPreview).toHaveBeenCalledWith(expect.any(File), true, true);
  expect([...preview().querySelectorAll('p')].map(({ textContent }) => textContent)).toEqual(['季度報告', '這一季的訂單比去年多', '', '圖片後面的說明']);
  expect(preview().querySelectorAll('img')).toHaveLength(1);
  expect(status()).toBe('共 2 頁，可以下載');
  fireEvent.click(screen.getByRole('button', { name: '下載 Word' }));
  await waitFor(() => expect(status()).toBe('已下載 Word 檔'));
  expect(saved).toEqual(['季報.docx']);
  const [document, pictures] = buildDocx.mock.lastCall!;
  expect(document.sections[0].blocks.map(({ kind }: { kind: string }) => kind)).toEqual(['text', 'text', 'picture', 'text', 'text']);
  expect(pictures).toHaveLength(1);
  // 預覽畫過的圖直接用。
  expect(figure).toHaveBeenCalledTimes(1);
});

it('arranges the document again without reading the file or drawing the pictures again', async () => {
  await openFile();
  fireEvent.click(screen.getByLabelText('保留照片、圖表與背景'));
  await waitFor(() => expect(preview().querySelectorAll('img')).toHaveLength(0));
  fireEvent.click(screen.getByLabelText('保留照片、圖表與背景'));
  await waitFor(() => expect(preview().querySelectorAll('img')).toHaveLength(1));
  fireEvent.click(screen.getByLabelText('PDF 的每一頁都從新的一頁開始'));
  await waitFor(() => expect(status()).toBe('共 2 頁，可以下載'));
  expect([openPdfPreview.mock.calls.length, figure.mock.calls.length]).toEqual([1, 1]);
  fireEvent.click(screen.getByRole('button', { name: '下載 Word' }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(buildDocx.mock.lastCall![0].sections[0].blocks.at(-1).newPage).toBe(true);
});

it('says what cannot be edited afterwards', async () => {
  const scan = page([], [{ ...photo, left: 0, top: 0, right: 595, bottom: 842 }]);
  const broken = page([write('\ue001\ue002\ue003'.repeat(10), 100, 80, 10, 'Broken')]);
  pages = [scan, scan];
  const { unmount } = await openFile();
  expect(screen.getByText(/這份 PDF 沒有文字/)).toBeTruthy();
  unmount();
  pages = [report, broken];
  more = { hasForm: true };
  await openFile();
  expect(screen.getByText(/有 1 頁沒有記下每個字是什麼/)).toBeTruthy();
  expect(screen.getByText(/填在欄位裡的內容不會放進 Word/)).toBeTruthy();
});

it('refuses files with too many pages before reading them', async () => {
  const marks = vi.fn();
  more = { pageCount: 301, marks };
  const { container } = render(<PdfWord />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], '厚.pdf')] } });
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('這份 PDF 有 301 頁，一次最多轉 300 頁'));
  expect(marks).not.toHaveBeenCalled();
});

it('frees the pictures when leaving', async () => {
  const { unmount } = await openFile();
  unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:1');
});
