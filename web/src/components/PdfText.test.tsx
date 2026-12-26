// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TextPiece } from '../lib/pdf-text';
import { PdfText } from './PdfText';

const { openPdfPreview } = vi.hoisted(() => ({ openPdfPreview: vi.fn() }));
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));

const saved: Array<{ name: string; text: Promise<string> }> = [];
const copied: string[] = [];
let content: string[][] = [];
const piece = (text: string, index: number): TextPiece => ({ text, x: 50, y: 100 + index * 60, width: text.length * 12, size: 12, angle: 0 });

beforeEach(() => {
  saved.length = copied.length = 0;
  content = [['第一頁的字'], [], ['第三頁的字', '結束']];
  openPdfPreview.mockImplementation(async () => ({
    pageCount: content.length, signed: false, close: () => undefined, thumbnail: async () => null,
    size: async () => ({ width: 595, height: 842 }), pieces: async (page: number) => content[page]!.map(piece),
  }));
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
  let blob: Blob;
  URL.createObjectURL = (made) => { blob = made as Blob; return 'blob:1'; };
  URL.revokeObjectURL = () => undefined;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.push({ name: this.download, text: blob.text() }); });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function openFile() {
  const { container } = render(<PdfText />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], '說明書.pdf')] } });
  await screen.findByRole('list', { name: 'PDF 頁面' });
}
const text = () => (screen.queryByLabelText('取出的文字') as HTMLTextAreaElement | null)?.value;
const status = () => screen.getByRole('status').textContent;

it('shows the text right away, copies it and saves it as TXT', async () => {
  await openFile();
  await waitFor(() => expect(text()).toBe('第一頁的字\n\n第三頁的字\n\n結束'));
  expect(status()).toBe('3 頁，12 字');
  expect(screen.getByText('第 2 頁沒有文字，可能是圖片或空白頁。')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '複製文字' }));
  await waitFor(() => expect(status()).toBe('已複製 12 字'));
  expect(copied).toEqual([text()]);
  fireEvent.click(screen.getByRole('button', { name: '下載 TXT' }));
  expect(saved[0]!.name).toBe('說明書.txt');
  expect(await saved[0]!.text).toBe(text());
});

it('follows the chosen pages and settings without reading the file again', async () => {
  await openFile();
  await waitFor(() => expect(text()).toBeTruthy());
  fireEvent.change(screen.getByLabelText(/要取出的頁碼/), { target: { value: '3' } });
  expect(text()).toBe('第三頁的字\n\n結束');
  fireEvent.click(screen.getByLabelText('在每一頁前面標上「第幾頁」'));
  expect(text()).toBe('【第 3 頁】\n第三頁的字\n\n結束');
  expect(openPdfPreview).toHaveBeenCalledTimes(1);
});

it('explains a scanned file and offers nothing to download', async () => {
  content = [[], []];
  await openFile();
  await screen.findByText(/這份 PDF 沒有文字，可能是掃描或拍照做成的/);
  expect(text()).toBeUndefined();
  expect(screen.getByRole('button', { name: '下載 TXT' })).toHaveProperty('disabled', true);
  expect(status()).toBe('沒有可以取出的文字');
});

it('selects the text when the browser does not allow copying', async () => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('blocked'); } } });
  await openFile();
  await waitFor(() => expect(text()).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: '複製文字' }));
  await waitFor(() => expect(status()).toContain('瀏覽器不允許複製'));
  const area = screen.getByLabelText('取出的文字') as HTMLTextAreaElement;
  expect(area.selectionEnd - area.selectionStart).toBe(area.value.length);
});

it('warns about pages that come out as symbols', async () => {
  content = [['一般的文字'], ['!"#$%&\'()*+,-./:;<=>?@[]']];
  await openFile();
  await screen.findByText(/第 2 頁取出來大多是符號/);
});
