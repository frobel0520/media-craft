// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PdfEditRequest, PdfEditResponse, PdfGrayResult } from '../lib/pdf-limits';
import { PdfGray } from './PdfGray';

const { openPdfPreview } = vi.hoisted(() => ({ openPdfPreview: vi.fn() }));
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));

const requests: PdfEditRequest[] = [];
const saved: string[] = [];
let reply: (data: PdfEditResponse) => void;

beforeEach(() => {
  requests.length = saved.length = 0;
  openPdfPreview.mockImplementation(async () => ({
    pageCount: 3, signed: false, close: () => undefined,
    image: async () => ({ blob: new Blob(['page']), width: 100, height: 140, scale: 2 }),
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

async function convert(gray: PdfGrayResult) {
  const { container } = render(<PdfGray />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['pdf'], 'report.pdf')] } });
  await screen.findByRole('img', { name: '第 1 頁' });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '下載 PDF' })));
  reply({ ok: true, buffer: new ArrayBuffer(8), pageCount: 3, gray });
}

it('shows the pages without colour and downloads in one step', async () => {
  await convert({ changed: true, covered: 0, notes: 0 });
  expect(requests).toEqual([{ type: 'gray', file: expect.any(File) }]);
  expect(saved).toEqual(['report-gray.pdf']);
  expect(screen.getByText('已下載，看起來和印出來都是灰階')).toBeTruthy();
  expect(document.querySelector('#pdf-gray-light feColorMatrix')!.getAttribute('values')!.split(' ')).toHaveLength(20);
});

it('says what could not be changed directly', async () => {
  await convert({ changed: true, covered: 2, notes: 1 });
  expect(screen.getByText('已下載，看起來和印出來都是灰階；有 2 頁的圖片不能直接換色，改成蓋上一層去色；有 1 頁的註解還有顏色')).toBeTruthy();
});

it('says when there was nothing to change', async () => {
  await convert({ changed: false, covered: 0, notes: 0 });
  expect(screen.getByText('已下載。這份 PDF 本來就沒有顏色')).toBeTruthy();
});
