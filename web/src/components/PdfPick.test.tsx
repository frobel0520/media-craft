// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PdfPick } from './PdfPick';

const { openPdfPreview, runPdf, saveFile } = vi.hoisted(() => ({ openPdfPreview: vi.fn(), runPdf: vi.fn(), saveFile: vi.fn() }));
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));
vi.mock('../lib/pdf-job', () => ({ runPdf }));
vi.mock('../lib/save-file', () => ({ saveFile }));
vi.mock('../lib/wasm-url', () => ({ currentWasmUrl: () => 'test.wasm' }));

const closed: string[] = [];

beforeEach(() => {
  closed.length = 0;
  openPdfPreview.mockReset().mockImplementation(async (file: File) => {
    if (file.name.startsWith('locked')) throw new Error(`${file.name}：這份 PDF 有密碼`);
    return { pageCount: 5, thumbnail: async () => null, close: () => closed.push(file.name) };
  });
  runPdf.mockReset().mockImplementation(async ({ inputs }: { inputs: Array<{ range: string }> }) => ({
    buffer: new ArrayBuffer(1024), pageCount: inputs[0]!.range === '2-5' ? 4 : 3,
  }));
  saveFile.mockReset();
});
afterEach(cleanup);

const add = async (name: string) => {
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], name, { type: 'application/pdf' })] } });
  await screen.findByText(`${name}（5 頁）`);
};
const page = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name });
const button = () => screen.getByRole<HTMLButtonElement>('button', { name: '下載 PDF' });
const range = () => runPdf.mock.lastCall![0].inputs[0].range;

it('keeps the pages that were clicked', async () => {
  render(<PdfPick />);
  await add('book.pdf');
  expect(button().disabled).toBe(true);
  expect(screen.getByText('請點要留下的頁')).toBeTruthy();
  for (const name of ['第 4 頁', '第 1 頁', '第 3 頁']) fireEvent.click(page(name));
  const field = screen.getByLabelText<HTMLInputElement>(/^要留下的頁/);
  expect(field.value).toBe('1,3-4');
  fireEvent.click(button());
  await screen.findByText('完成，共 3 頁，1.0 KB');
  expect(range()).toBe('1,3-4');
  expect(saveFile.mock.lastCall![0].name).toBe('book-pages.pdf');
  // 換了選擇，先前的「完成」就不算數。
  fireEvent.change(field, { target: { value: '2, 9' } });
  expect(screen.queryByText(/^完成/)).toBeNull();
  expect(button().disabled).toBe(true);
  expect(screen.getAllByText(/頁碼必須在 1–5 之間/).length).toBeGreaterThan(0);
  fireEvent.change(field, { target: { value: '2' } });
  expect(page('第 2 頁').checked).toBe(true);
  fireEvent.change(field, { target: { value: '' } });
  expect(screen.getByText('請點要留下的頁')).toBeTruthy();
});

it('removes the pages that were clicked, but never all of them', async () => {
  render(<PdfPick remove />);
  await add('book.pdf');
  fireEvent.click(page('刪除第 1 頁'));
  expect(screen.getByText('刪除 1 頁，留下 4 頁')).toBeTruthy();
  fireEvent.click(button());
  await screen.findByText('完成，共 4 頁，1.0 KB');
  expect(range()).toBe('2-5');
  fireEvent.click(screen.getByRole('button', { name: '全選' }));
  expect(screen.getByText('至少要留下一頁')).toBeTruthy();
  expect(button().disabled).toBe(true);
});

it('keeps the open file when another one cannot be read', async () => {
  render(<PdfPick />);
  await add('book.pdf');
  fireEvent.click(page('第 2 頁'));
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'locked.pdf', { type: 'application/pdf' })] } });
  expect((await screen.findByRole('alert')).textContent).toBe('locked.pdf：這份 PDF 有密碼');
  expect(page('第 2 頁').checked).toBe(true);
  await add('other.pdf');
  expect(closed).toEqual(['book.pdf']);
  expect(page('第 2 頁').checked).toBe(false);
});
