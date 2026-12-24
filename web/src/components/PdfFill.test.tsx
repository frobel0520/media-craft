// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Filled } from '../lib/pdf-fill';
import type { PdfEditRequest, PdfResponse } from '../lib/pdf-limits';
import { PdfFill } from './PdfFill';

const openPdfPreview = vi.hoisted(() => vi.fn());
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));
const toStamps = vi.hoisted(() => vi.fn());
vi.mock('../lib/pdf-fill', async (original) => ({ ...(await original<object>()), toStamps }));

const requests: Array<Extract<PdfEditRequest, { type: 'stamp' }>> = [];
const saved: string[] = [];
let reply: (data: PdfResponse) => void;

beforeEach(() => {
  requests.length = saved.length = 0;
  toStamps.mockReset().mockResolvedValue({ images: [], stamps: [] });
  openPdfPreview.mockImplementation(async (file: File) => ({
    pageCount: 2, signed: false, hasForm: file.name === 'form.pdf', close: () => undefined,
    image: async (page: number) => ({ blob: new Blob([`${page}`]), width: 1000, height: 1400, scale: 2, reduced: false }),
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
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  // 頁面在畫面上的大小：一點等於一像素。
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 500, height: 700 } as DOMRect);
  HTMLElement.prototype.setPointerCapture = () => undefined;
  URL.createObjectURL = () => 'blob:page';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

let layer: () => HTMLElement;
async function openFile(name = 'contract.pdf') {
  const { container } = render(<PdfFill />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['pdf'], name)] } });
  await screen.findByAltText('第 1 頁');
  layer = () => container.querySelector<HTMLElement>('.pdf-fill-layer')!;
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const choose = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));
const at = (clientX: number, clientY: number) => fireEvent.click(layer(), { clientX, clientY });
const type = (value: string) => fireEvent.change(screen.getByLabelText('文字'), { target: { value } });
const names = () => screen.queryAllByRole('group', { name: /^第 \d+ 項/ }).map((item) => item.getAttribute('aria-label')!.split('，')[0]);
async function sent(): Promise<Filled[]> {
  click('下載 PDF');
  await waitFor(() => expect(requests).toHaveLength(1));
  return toStamps.mock.calls[0][0] as Filled[];
}

it('puts text where the page was clicked, one entry after another', async () => {
  await openFile();
  expect((screen.getByRole('button', { name: '下載 PDF' }) as HTMLButtonElement).disabled).toBe(true);
  at(100, 200);
  expect(document.activeElement).toBe(screen.getByLabelText('文字'));
  type('王小明');
  type('王小明先生');
  at(300, 400);
  expect((screen.getByLabelText('文字') as HTMLTextAreaElement).value).toBe('');
  type('台北市');
  expect(names()).toEqual(['第 1 項：王小明先生', '第 2 項：台北市']);
  // 一段文字打了好幾次，復原一次就整段拿掉。
  click('復原');
  expect(names()).toEqual(['第 1 項：王小明先生']);
  click('重做');
  const items = await sent();
  expect(items).toMatchObject([{ page: 0, text: '王小明先生', size: 12, x: 100, y: 192.5 }, { text: '台北市', x: 300, y: 392.5 }]);
  reply({ ok: true, buffer: new ArrayBuffer(1), pageCount: 2 });
  await screen.findByText('已下載，共填了 2 處');
  expect(saved).toEqual(['contract-filled.pdf']);
});

it('ticks several boxes in a row and remembers the size', async () => {
  await openFile();
  choose('打勾');
  at(50, 60);
  fireEvent.change(screen.getByLabelText('記號大小（點）'), { target: { value: '20' } });
  at(250, 60);
  expect(names()).toEqual(['第 1 項：打勾', '第 2 項：打勾']);
  choose('紅色');
  expect(await sent()).toMatchObject([
    { kind: 'check', color: '#15181d', box: { x: 40, y: 50, width: 20, height: 20 } }, { kind: 'check', color: '#d32f2f', box: { x: 240, y: 50, width: 20, height: 20 } },
  ]);
});

it('fills in today and lets it be corrected', async () => {
  await openFile();
  choose('日期');
  const now = new Date();
  fireEvent.change(screen.getByLabelText('日期格式'), { target: { value: 'roc-words' } });
  at(100, 100);
  const date = `民國 ${now.getFullYear() - 1911} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日`;
  expect(names()).toEqual([`第 1 項：${date}`]);
  type('民國 115 年 1 月 1 日');
  expect(names()).toEqual(['第 1 項：民國 115 年 1 月 1 日']);
});

it('keeps entries with their page and removes empty text', async () => {
  await openFile();
  at(100, 100);
  type('第一頁');
  click('下一頁');
  await screen.findByAltText('第 2 頁');
  expect(names()).toEqual([]);
  // 沒有點過頁面時放在中間。
  type('第二頁');
  expect(names()).toEqual(['第 1 項：第二頁']);
  type('');
  expect(names()).toEqual([]);
  expect((await sent()).map(({ page }) => page)).toEqual([0]);
});

it('explains what happens to fields that can be typed in', async () => {
  await openFile();
  expect(screen.queryByText(/有可以直接輸入的欄位/)).toBeNull();
  cleanup();
  await openFile('form.pdf');
  screen.getByText(/有可以直接輸入的欄位/);
});
