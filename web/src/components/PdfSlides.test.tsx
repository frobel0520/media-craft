// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Letter, PageContent } from '../lib/page-marks';
import { PdfSlides } from './PdfSlides';

const { openPdfPreview, buildPptx } = vi.hoisted(() => ({ openPdfPreview: vi.fn(), buildPptx: vi.fn() }));
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));
vi.mock('../lib/pptx', async (original) => ({ ...await original<typeof import('../lib/pptx')>(), buildPptx }));

const write = (text: string, y: number, x = 80, size = 20): Letter[] => Array.from(text).map((letter, index) => (
  { text: letter, x: x + index * size, y, width: size, size, angle: 0, starts: index === 0, look: { font: { name: 'Arial' }, color: '#000000', outlined: false } }
));
const page = (letters: Letter[][], shapes: PageContent['shapes'] = []): PageContent => ({ letters: letters.flat(), across: [], down: [], shapes });
const photo: PageContent['shapes'][number] = { kind: 'image', left: 500, top: 100, right: 800, bottom: 300, color: null, pixels: 900, drawn: 7 };

const saved: string[] = [];
const layer = vi.fn();
let pages: PageContent[] = [];
let sizes: Array<{ width: number; height: number }> = [];
let more = {};
beforeEach(() => {
  saved.length = 0;
  pages = [page([write('季度報告', 100)], [photo]), page([write('第二張', 100)])];
  sizes = [];
  more = {};
  layer.mockReset().mockImplementation(async (_page: number, { only }: { only?: number[] }) => (only ? { blob: new Blob(['photo'], { type: 'image/jpeg' }) } : { color: '#ffffff' }));
  openPdfPreview.mockReset().mockImplementation(async () => ({
    pageCount: pages.length, signed: false, hasForm: false, close: () => undefined, thumbnail: async () => null, size: async (at: number) => sizes[at] ?? { width: 960, height: 540 },
    marks: async (at: number) => pages[at]!, links: async () => [], layer, ...more,
  }));
  buildPptx.mockReset().mockImplementation(async (slides: unknown[], artOf: (slide: unknown, index: number) => Promise<unknown>) => {
    for (const [index, slide] of slides.entries()) await artOf(slide, index);
    return new Blob(['pptx']);
  });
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
  const view = render(<PdfSlides />);
  fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], '季報.pdf')] } });
  await waitFor(() => expect(status()).toMatch(/可以下載|第 1/));
  return view;
}

it('shows each slide and saves all of them', async () => {
  await openFile();
  expect(openPdfPreview).toHaveBeenCalledWith(expect.any(File), true);
  const slide = () => screen.getByRole('img', { name: /張投影片/ });
  await waitFor(() => expect(slide().textContent).toBe('季度報告'));
  expect(slide().querySelectorAll('img')).toHaveLength(1);
  // 照片另外放，背景裡不要再畫一次。
  expect(layer.mock.calls.map(([at, { except, only }]) => [at, except, only])).toEqual([[0, [7], undefined], [0, undefined, [7]]]);
  fireEvent.click(screen.getByRole('button', { name: '下一張' }));
  await waitFor(() => expect(slide().textContent).toBe('第二張'));
  expect(status()).toBe('共 2 張投影片，可以下載');
  fireEvent.click(screen.getByRole('button', { name: '下載 PowerPoint' }));
  await waitFor(() => expect(status()).toBe('已下載 PowerPoint 檔'));
  expect(saved).toEqual(['季報.pptx']);
  // 看過的那兩張直接用。
  expect(layer).toHaveBeenCalledTimes(3);
});

it('leaves the photos in the background when asked to', async () => {
  await openFile();
  await waitFor(() => expect(screen.getByRole('img', { name: '第 1 張投影片' }).querySelectorAll('img')).toHaveLength(1));
  layer.mockClear();
  fireEvent.click(screen.getByLabelText('照片可以單獨移動或替換'));
  await waitFor(() => expect(layer).toHaveBeenCalledTimes(1));
  expect(layer.mock.calls[0]![1]).toMatchObject({ except: [], text: false });
  expect(screen.getByRole('img', { name: '第 1 張投影片' }).querySelectorAll('img')).toHaveLength(0);
});

it('tells what cannot be edited afterwards', async () => {
  pages = [page([]), page([write('有字', 100)])];
  sizes = [{ width: 960, height: 540 }, { width: 595, height: 842 }];
  more = { hasForm: true };
  await openFile();
  expect(screen.getByText('有 1 頁沒有文字，會是一張圖片，不能改字。')).toBeTruthy();
  expect(screen.getByText(/頁面有 2 種大小/)).toBeTruthy();
  expect(screen.getByText(/填在欄位裡的內容不會放進投影片/)).toBeTruthy();
});

it('refuses very long files before reading them', async () => {
  more = { pageCount: 301 };
  const view = render(<PdfSlides />);
  fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], '長.pdf')] } });
  await waitFor(() => expect(screen.getByText(/有 301 頁，一次最多轉 300 頁/)).toBeTruthy());
  expect(screen.queryByRole('img', { name: /張投影片/ })).toBeNull();
});
