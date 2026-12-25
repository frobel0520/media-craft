// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PdfEditRequest, PdfEditResponse } from '../lib/pdf-limits';
import type { Margins } from '../lib/pdf-trim';
import { PdfCrop } from './PdfCrop';

const { openPdfPreview, readMargins } = vi.hoisted(() => ({ openPdfPreview: vi.fn(), readMargins: vi.fn() }));
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));
vi.mock('../lib/pdf-trim', async (original) => ({ ...await original<typeof import('../lib/pdf-trim')>(), readMargins }));

const MM = 72 / 25.4;
/** 封面滿版，第 2、3 頁的白邊寬度不同；單位是公釐。 */
const FOUND = [[0, 0, 0, 0], [30, 25, 20, 15], [20, 25, 30, 15]];
const requests: Array<Extract<PdfEditRequest, { type: 'crop' }>> = [];
const saved: string[] = [];
let reply: (data: PdfEditResponse) => void;

beforeEach(() => {
  requests.length = saved.length = 0;
  const size = { width: 210 * MM, height: 297 * MM };
  openPdfPreview.mockImplementation(async () => ({
    pageCount: 3, signed: false, close: () => undefined,
    size: async () => size,
    image: async (page: number, _options: unknown, signal: AbortSignal) => {
      signal.throwIfAborted();
      return { blob: new Blob([`${page}`]), ...size, scale: 1, reduced: false };
    },
  }));
  readMargins.mockImplementation(async (blob: Blob): Promise<Margins> => {
    const [left, top, right, bottom] = FOUND[Number(await blob.text())].map((mm) => mm * MM);
    return { left, top, right, bottom };
  });
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: PdfEditResponse }) => void;
    postMessage(request: (typeof requests)[number]) {
      requests.push(request);
      reply = (data) => act(() => this.onmessage!({ data }));
    }
    terminate() { /* 沒有要做的事 */ }
  });
  // jsdom 的 Blob 沒有 text()。
  Blob.prototype.text ??= function text(this: Blob) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(this);
    });
  };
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
const sides = () => ['上', '下', '左', '右'].map((label) => Number(screen.getByLabelText<HTMLInputElement>(label, { exact: true }).value));
const choose = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => act(async () => fireEvent.click(screen.getByRole('button', { name })));
async function openFile() {
  const { container } = render(<PdfCrop />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['pdf'], 'novel.pdf')] } });
  await screen.findByText(/頁會裁切/);
}
async function turnTo(page: number) {
  await press('下一頁');
  await screen.findByAltText(`第 ${page} 頁`);
}

it('finds the margins by itself and leaves a full-page cover alone', async () => {
  await openFile();
  expect(status()).toBe('2 頁會裁切');
  expect(screen.getByText('這一頁的內容到紙邊，沒有白邊可以裁。')).toBeTruthy();
  await turnTo(2);
  // 兩頁取比較窄的一邊，再各留 3 公釐。
  expect(sides()).toEqual([22, 12, 17, 17]);
  expect(status()).toBe('2 頁會裁切，這頁剩 176 × 263 公釐');

  await press('下載 PDF');
  const [cover, second, third] = requests[0].boxes;
  expect(cover).toBeNull();
  expect(second).toEqual(third);
  expect(second!.x).toBeCloseTo(17 / 210);
  expect(second!.y).toBeCloseTo(22 / 297);
  expect(second!.width).toBeCloseTo(176 / 210);
  reply({ ok: true, buffer: new ArrayBuffer(8), pageCount: 3 });
  expect(saved).toEqual(['novel-cropped.pdf']);
  expect(status()).toBe('已下載，裁切了 2 頁');
});

it('cuts facing pages or every page on its own', async () => {
  await openFile();
  await turnTo(2);
  choose(/^裁切方式/, 'sides');
  choose(/^內容四周留多少/, '0');
  expect(sides()).toEqual([25, 15, 30, 20]);
  await turnTo(3);
  expect(sides()).toEqual([25, 15, 20, 30]);
  choose(/^裁切方式/, 'each');
  await press('這頁不裁切');
  expect(sides()).toEqual([0, 0, 0, 0]);
  expect(status()).toBe('1 頁會裁切');
  await press('自動去白邊');
  expect(status()).toContain('2 頁會裁切');
});

it('takes typed widths and a page range', async () => {
  await openFile();
  await turnTo(2);
  fireEvent.change(screen.getByLabelText('左', { exact: true }), { target: { value: '40.5' } });
  fireEvent.blur(screen.getByLabelText('左', { exact: true }));
  expect(sides()).toEqual([22, 12, 40.5, 17]);
  // 用方向鍵移動範圍，大小不變。
  fireEvent.keyDown(screen.getByRole('group', { name: /裁切範圍/ }), { key: 'ArrowLeft' });
  expect(sides()[2] + sides()[3]).toBeCloseTo(57.5);
  choose(/^要裁哪幾頁/, '3');
  expect(screen.getByText('這一頁不在要裁的範圍，會維持原樣。')).toBeTruthy();
  expect(status()).toBe('1 頁會裁切');
  choose(/^要裁哪幾頁/, '9');
  expect(status()).toContain('頁碼必須在 1–3 之間');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '下載 PDF' }).disabled).toBe(true);
});

it('can stop looking for margins and crop by hand', async () => {
  let finish: () => void = () => undefined;
  readMargins.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(null); }));
  const { container } = render(<PdfCrop />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['pdf'], 'novel.pdf')] } });
  await screen.findByText('正在找白邊…第 1／3 頁');
  await press('取消');
  await act(async () => finish());
  expect(status()).toBe('沒有要裁切的頁面，請拖曳頁面上的框');
  fireEvent.change(screen.getByLabelText('上', { exact: true }), { target: { value: '10' } });
  expect(status()).toContain('全部 3 頁會裁切');
  await press('自動去白邊');
  await screen.findByText('2 頁會裁切');
});
