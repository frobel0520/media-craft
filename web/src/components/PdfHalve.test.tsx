// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PdfEditRequest, PdfEditResponse } from '../lib/pdf-limits';
import { PdfHalve } from './PdfHalve';

const { openPdfPreview, readFold } = vi.hoisted(() => ({ openPdfPreview: vi.fn(), readFold: vi.fn() }));
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));
vi.mock('../lib/pdf-fold', async (original) => ({ ...await original<typeof import('../lib/pdf-fold')>(), readFold }));

/** 直的封面，後面三頁是攤開的書；第 3 頁找不到中縫。 */
const SIZES = [[300, 400], [800, 400], [800, 400], [800, 400]].map(([width, height]) => ({ width: width!, height: height! }));
const FOLDS = [null, 0.48, null, 0.52];
const requests: Array<Extract<PdfEditRequest, { type: 'halve' }>> = [];
const saved: string[] = [];
let reply: (data: PdfEditResponse) => void;

beforeEach(() => {
  requests.length = saved.length = 0;
  let asked = 0;
  readFold.mockImplementation(async () => FOLDS[asked++ % FOLDS.length]);
  openPdfPreview.mockImplementation(async () => ({
    pageCount: SIZES.length, signed: false, close: () => undefined,
    size: async (page: number) => SIZES[page],
    image: async (page: number, _options: unknown, signal: AbortSignal) => {
      signal.throwIfAborted();
      return { blob: new Blob([`${page}`]), ...SIZES[page], scale: 1, reduced: false };
    },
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

const status = () => screen.getAllByRole('status').at(-1)!.textContent;
const pick = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => act(async () => fireEvent.click(screen.getByRole('button', { name })));
const line = () => screen.getByRole('slider', { name: '切開的位置' });
async function openFile() {
  const { container } = render(<PdfHalve />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['pdf'], 'book.pdf')] } });
  await screen.findByText(/頁會變成/);
}
async function turnTo(page: number) {
  await press('下一頁');
  await screen.findByAltText(`第 ${page} 頁`);
}

it('finds each fold, leaves the cover alone and numbers the new pages', async () => {
  await openFile();
  expect(status()).toBe('4 頁會變成 7 頁');
  expect(screen.getByText(/這一頁不拆，維持原樣。/)).toBeTruthy();
  expect(screen.queryByRole('slider')).toBeNull();
  await turnTo(2);
  expect(line().getAttribute('aria-valuenow')).toBe('48');
  expect(screen.getAllByText(/^第 \d 頁$/).map((pill) => pill.textContent)).toEqual(['第 2 頁', '第 3 頁']);
  pick('先放哪一邊', 'end');
  expect(screen.getAllByText(/^第 \d 頁$/).map((pill) => pill.textContent)).toEqual(['第 3 頁', '第 2 頁']);
  await press('下載 PDF');
  // 找不到中縫的頁面照其他頁切。
  expect(requests[0]!.plan).toEqual({ way: 'across', first: 'end', cuts: [null, 0.48, 0.52, 0.52] });
  reply({ ok: true, buffer: new ArrayBuffer(1), pageCount: 7 });
  expect(saved).toEqual(['book-halves.pdf']);
  expect(status()).toBe('已下載，共 7 頁');
});

it('moves one line, or all of them together', async () => {
  await openFile();
  await turnTo(2);
  fireEvent.keyDown(line(), { key: 'ArrowRight', shiftKey: true });
  expect(line().getAttribute('aria-valuenow')).toBe('50');
  await turnTo(3);
  expect(line().getAttribute('aria-valuenow')).toBe('52');
  fireEvent.change(screen.getByRole('combobox', { name: '切開的位置' }), { target: { value: 'all' } });
  fireEvent.keyDown(line(), { key: 'ArrowLeft', shiftKey: true });
  await press('下載 PDF');
  expect(requests[0]!.plan.cuts.map((at) => at && Math.round(at * 100))).toEqual([null, 50, 50, 50]);
});

it('splits the pages people type, and says when they are wrong', async () => {
  await openFile();
  pick('要拆哪幾頁', '1,4');
  expect(status()).toBe('4 頁會變成 6 頁');
  expect(line()).toBeTruthy();
  pick('要拆哪幾頁', '9');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '下載 PDF' }).disabled).toBe(true);
});
