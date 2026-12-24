// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Box } from '../lib/crop-box';
import type { PdfEditRequest, PdfResponse } from '../lib/pdf-limits';
import { PdfRedact } from './PdfRedact';

const openPdfPreview = vi.hoisted(() => vi.fn());
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));
const blackOut = vi.hoisted(() => vi.fn());
vi.mock('../lib/pdf-black-out', () => ({ blackOut, REDACT_DPI: 200 }));

const requests: Array<Extract<PdfEditRequest, { type: 'redact' }>> = [];
const saved: string[] = [];
let reply: (data: PdfResponse) => void;
let signed = false;
/** 畫到第幾頁要停住，模擬很久才畫完。 */
let stuckAt = -1;

beforeEach(() => {
  requests.length = saved.length = 0;
  signed = false;
  stuckAt = -1;
  blackOut.mockReset().mockResolvedValue(new ArrayBuffer(1));
  openPdfPreview.mockImplementation(async () => ({
    pageCount: 3, signed, close: () => undefined,
    image: async (page: number, { dpi }: { dpi: number }) => {
      if (dpi === 200 && page === stuckAt) await new Promise(() => undefined);
      return { blob: new Blob([`${page}`]), width: 1000, height: 1400, scale: 2, reduced: false };
    },
  }));
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: PdfResponse }) => void;
    postMessage(request: (typeof requests)[number]) {
      requests.push(request);
      reply = (data) => act(() => this.onmessage!({ data }));
    }
    terminate() { /* 不需要 */ }
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.push(this.download); });
  HTMLElement.prototype.setPointerCapture = () => undefined;
  URL.createObjectURL = () => 'blob:page';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openFile() {
  const { container } = render(<PdfRedact />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['pdf'], 'contract.pdf')] } });
  await screen.findByAltText('第 1 頁');
  return container;
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const boxes = () => screen.queryAllByRole('group', { name: /^第 \d+ 處/ });
const boxesSent = () => blackOut.mock.calls.map(([, sent]) => (sent as Box[]).length);

it('turns the whole file into pictures unless told to keep the other pages', async () => {
  await openFile();
  expect(button('下載 PDF').disabled).toBe(true);
  click('加入方框');
  expect(boxes()).toHaveLength(1);
  screen.getByText('已塗 1 處，3 頁會變成圖片');
  click('下載 PDF');
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0].pages.map(({ page }) => page)).toEqual([0, 1, 2]);
  expect(boxesSent()).toEqual([1, 0, 0]);
  reply({ ok: true, buffer: new ArrayBuffer(1), pageCount: 3 });
  await screen.findByText('已下載，3 頁已換成圖片');
  expect(saved).toEqual(['contract-redacted.pdf']);

  // 改了設定，先前的完成訊息就不再顯示。
  fireEvent.click(screen.getByRole('checkbox', { name: '沒塗到的頁面保留文字' }));
  screen.getByText('已塗 1 處，1 頁會變成圖片');
  click('下載 PDF');
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(requests[1].pages.map(({ page }) => page)).toEqual([0]);
});

it('keeps boxes with their page and copies one to every page', async () => {
  await openFile();
  click('加入方框');
  click('下一頁');
  await screen.findByAltText('第 2 頁');
  expect(boxes()).toHaveLength(0);
  expect(button('刪除方框').disabled).toBe(true);
  click('上一頁');
  await screen.findByAltText('第 1 頁');
  fireEvent.focus(boxes()[0]);
  fireEvent.pointerDown(boxes()[0], { button: 0, pointerId: 1 });
  fireEvent.pointerUp(boxes()[0], { pointerId: 1 });
  click('每頁同一位置都塗');
  screen.getByText('已塗 3 處，3 頁會變成圖片');
  click('復原');
  screen.getByText('已塗 1 處，3 頁會變成圖片');
  click('清空');
  screen.getByText('還沒有塗任何地方，請在頁面上拖曳');
});

it('stops at once when cancelled halfway', async () => {
  stuckAt = 1;
  await openFile();
  click('加入方框');
  click('下載 PDF');
  await screen.findByText('正在處理第 2／3 頁…');
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('33');
  click('取消');
  screen.getByText('已取消');
  expect(requests).toHaveLength(0);
  expect(button('下載 PDF').disabled).toBe(false);
});

it('warns that a signed file loses its signature', async () => {
  signed = true;
  await openFile();
  screen.getByText('這份 PDF 已有數位簽章，塗黑後簽章會失效。');
});
