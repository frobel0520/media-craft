// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FEATURES } from '../lib/features';
import type { PdfEditRequest, PdfEditResponse } from '../lib/pdf-limits';
import { PdfSheets } from './PdfSheets';
import { CurrentEntry, entryFor } from './ToolPane';

const openPdfPreview = vi.hoisted(() => vi.fn());
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));

const requests: Array<Extract<PdfEditRequest, { type: 'sheets' }>> = [];
const saved: string[] = [];
let reply: (data: PdfEditResponse) => void;

beforeEach(() => {
  requests.length = saved.length = 0;
  openPdfPreview.mockImplementation(async () => ({
    pageCount: 5, signed: false, close: () => undefined,
    // 第 1 頁是橫的，其他是 A4 直式。
    size: async (page: number) => (page === 0 ? { width: 960, height: 540 } : { width: 595, height: 842 }),
    image: async (page: number) => ({ blob: new Blob([`${page}`]), width: 400, height: 600, scale: 1, reduced: false }),
  }));
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: PdfEditResponse }) => void;
    postMessage(request: (typeof requests)[number]) {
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

async function openFile(title = 'PDF 多頁合一') {
  const { container } = render(<CurrentEntry value={entryFor(FEATURES.find((feature) => feature.title === title)!)}><PdfSheets /></CurrentEntry>);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['pdf'], 'report.pdf')] } });
  await screen.findByAltText('第 1 頁');
}
const choose = async (label: string, value: string) => { await act(async () => fireEvent.change(screen.getByLabelText(label), { target: { value } })); };
const status = () => screen.getAllByRole('status').at(-1)!.textContent;
const shown = () => screen.getAllByRole('img').map((image) => image.getAttribute('alt'));
const download = () => screen.getByRole<HTMLButtonElement>('button', { name: '下載 PDF' });

it('shows how the pages are laid out and sends the same layout', async () => {
  await openFile();
  expect(status()).toBe('5 頁排成 3 張');
  expect(shown()).toEqual(['第 1 頁', '第 2 頁']);
  await choose('每張幾頁', '4');
  expect(status()).toBe('5 頁排成 2 張');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '下一張' })));
  expect(shown()).toEqual(['第 5 頁']);

  await act(async () => fireEvent.click(download()));
  expect(requests[0].plan.sheets).toEqual([[0, 1, 2, 3], [4, null, null, null]]);
  // 第一頁是橫的，紙也用橫的。
  expect(requests[0].plan.sheet.width).toBeGreaterThan(requests[0].plan.sheet.height);
  reply({ ok: true, buffer: new ArrayBuffer(8), pageCount: 2 });
  expect(saved).toEqual(['report-4in1.pdf']);
  expect(status()).toBe('已下載，共 2 張');
});

it('follows the first chosen page and rejects wrong ranges', async () => {
  await openFile();
  await choose('要放哪幾頁', '3-9');
  expect(status()).toBe('頁碼必須在 1–5 之間，而且要由小到大');
  expect(download().disabled).toBe(true);
  await choose('要放哪幾頁', '3-4');
  expect(status()).toBe('2 頁排成 1 張');
  await choose('排列方式', 'repeat');
  expect(status()).toBe('2 頁排成 2 張');
  expect(shown()).toEqual(['第 3 頁', '第 3 頁']);
  expect(screen.queryByLabelText('順序')).toBeNull();
});

it('orders a booklet for folding and says how to print it', async () => {
  await openFile('PDF 做成小冊子');
  expect(status()).toBe('5 頁排成 2 張紙，雙面共 4 面');
  expect(screen.getByText(/沿短邊翻面.*最後會多 3 頁空白/)).toBeTruthy();
  expect(screen.queryByLabelText('每張幾頁')).toBeNull();
  await choose('裝訂在哪一邊', 'right');
  await act(async () => fireEvent.click(download()));
  const { sheets, cells } = requests[0].plan;
  expect(sheets).toEqual([[null, 0], [1, null], [null, 2], [3, 4]]);
  expect(cells[0].x).toBeGreaterThan(cells[1].x);
  reply({ ok: true, buffer: new ArrayBuffer(8), pageCount: 4 });
  expect(saved).toEqual(['report-booklet.pdf']);
});
