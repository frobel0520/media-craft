// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PdfEditRequest, PdfEditResponse } from '../lib/pdf-limits';
import { PdfPaper } from './PdfPaper';

const { openPdfPreview } = vi.hoisted(() => ({ openPdfPreview: vi.fn() }));
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));

const SIZES = [{ width: 595.28, height: 841.89 }, { width: 420, height: 595 }, { width: 1031, height: 729 }];
const requests: PdfEditRequest[] = [];
const saved: string[] = [];
let reply: (data: PdfEditResponse) => void;

beforeEach(() => {
  requests.length = saved.length = 0;
  openPdfPreview.mockImplementation(async () => ({
    pageCount: 3, signed: false, close: () => undefined, size: async (page: number) => SIZES[page],
    image: async () => ({ blob: new Blob(['page']) }),
  }));
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: PdfEditResponse }) => void;
    postMessage(request: PdfEditRequest) {
      requests.push(request);
      reply = (data) => act(() => this.onmessage!({ data }));
    }
    terminate() { /* 沒有要做的事 */ }
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.push(this.download); });
  URL.createObjectURL = () => 'blob:page';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const choose = (label: string, value: string) => fireEvent.change(screen.getByRole('combobox', { name: label }), { target: { value } });
const press = (name: string) => act(async () => fireEvent.click(screen.getByRole('button', { name })));

it('says how many pages change and sends the chosen paper', async () => {
  const { container } = render(<PdfPaper />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['pdf'], 'mix.pdf')] } });
  await screen.findByText('3 頁中有 2 頁會改成 A4');
  expect(screen.getByText('原本 210 × 297 公釐，不用改')).toBeTruthy();
  await press('下一頁');
  expect(screen.getByText('原本 148 × 210 公釐，改成 210 × 297 公釐')).toBeTruthy();

  choose('紙張方向', 'portrait');
  choose('四周留白', '10');
  choose('紙張', 'first');
  fireEvent.click(screen.getByRole('checkbox'));
  expect(screen.getByText('3 頁中有 3 頁會改成和第一頁一樣大')).toBeTruthy();
  await press('下載 PDF');
  expect(requests).toEqual([{ type: 'paper', file: expect.any(File), options: { paper: 'first', turn: 'portrait', enlarge: false, margin: expect.closeTo(28.35, 1) } }]);
  reply({ ok: true, buffer: new ArrayBuffer(8), pageCount: 3 });
  expect(saved).toEqual(['mix-same-size.pdf']);
  expect(screen.getByText('已下載，改了 3 頁')).toBeTruthy();
});

it('has nothing to download when every page already fits', async () => {
  openPdfPreview.mockResolvedValue({ pageCount: 1, signed: false, close: () => undefined, size: async () => SIZES[0], image: async () => ({ blob: new Blob(['page']) }) });
  const { container } = render(<PdfPaper />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['pdf'], 'a4.pdf')] } });
  await screen.findByText('每一頁都已經是這個大小');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '下載 PDF' }).disabled).toBe(true);
});
