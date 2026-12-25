// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FEATURES } from '../lib/features';
import type { PdfEditRequest, PdfResponse } from '../lib/pdf-limits';
import { toRun } from '../lib/pdf-text-pick';
import { PdfDraw } from './PdfDraw';
import { CurrentEntry, entryFor } from './ToolPane';

const openPdfPreview = vi.hoisted(() => vi.fn());
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));

type Request = Extract<PdfEditRequest, { type: 'draw' }>;
const requests: Request[] = [];

beforeEach(() => {
  requests.length = 0;
  openPdfPreview.mockImplementation(async (file: File) => ({
    pageCount: 2, signed: false, hasForm: false, close: () => undefined,
    image: async (page: number) => ({ blob: new Blob([`${page}`]), width: 1000, height: 1400, scale: 2, reduced: false }),
    text: async () => (file.name === 'scan.pdf' ? [] : ['第一行的文字', '第二行的文字'].map((line, index) => toRun(line, { x: 50, y: 100 + index * 20, width: 60, height: 12 }, () => 1))),
  }));
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: PdfResponse }) => void;
    postMessage(request: Request) {
      requests.push(request);
      act(() => this.onmessage!({ data: { ok: true, buffer: new ArrayBuffer(8), pageCount: 2 } }));
    }
    terminate() { /* 不需要 */ }
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  // 頁面在畫面上的大小：一點等於一像素。
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 500, height: 700 } as DOMRect);
  HTMLElement.prototype.setPointerCapture = () => undefined;
  HTMLImageElement.prototype.decode = async () => undefined;
  URL.createObjectURL = () => 'blob:page';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

let layer: () => HTMLElement;
async function openFile(name = 'lecture.pdf', title = 'PDF 畫重點') {
  const { container } = render(<CurrentEntry value={entryFor(FEATURES.find((feature) => feature.title === title)!)}><PdfDraw /></CurrentEntry>);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['pdf'], name)] } });
  await screen.findByAltText('第 1 頁');
  layer = () => container.querySelector<HTMLElement>('.pdf-draw-layer')!;
  await waitFor(() => expect(layer()).toBeTruthy());
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const choose = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));
function drag(...path: Array<[number, number]>) {
  const [first, ...rest] = path;
  fireEvent.pointerDown(layer(), { button: 0, pointerId: 1, clientX: first[0], clientY: first[1] });
  for (const [clientX, clientY] of rest) fireEvent.pointerMove(layer(), { pointerId: 1, clientX, clientY });
  const [clientX, clientY] = path[path.length - 1];
  fireEvent.pointerUp(layer(), { pointerId: 1, clientX, clientY });
}
const names = () => screen.queryAllByRole('group', { name: /^第 \d+ 個標註/ }).map((item) => item.getAttribute('aria-label')!.split('，')[0].split('：')[1]);
async function sent(): Promise<Request> {
  click('下載 PDF');
  await waitFor(() => expect(requests).toHaveLength(1));
  return requests[0];
}

it('highlights the letters under the drag, and recolours or removes them afterwards', async () => {
  await openFile();
  expect((screen.getByRole('button', { name: '下載 PDF' }) as HTMLButtonElement).disabled).toBe(true);
  drag([61, 105], [70, 105], [89, 126]);
  expect(names()).toEqual(['畫重點']);
  choose('綠色');
  // 從已經畫的重點上面也能再畫。
  choose('底線');
  drag([51, 106], [79, 106]);
  expect(names()).toEqual(['畫重點', '底線']);
  const { items, fixed } = await sent();
  expect(fixed).toBe(false);
  expect(items).toMatchObject([
    { kind: 'lines', style: 'highlight', color: '#a4ea8f', page: 0, boxes: [{ x: 60, width: 50 }, { x: 50, width: 40 }] },
    { kind: 'lines', style: 'underline', color: '#d32f2f', boxes: [{ x: 50, width: 30 }] },
  ]);
});

it('selects a mark by tapping it, and leaves nothing behind on blank paper', async () => {
  await openFile();
  drag([61, 105], [89, 105]);
  choose('底線');
  drag([75, 105]);
  expect(screen.getByText('正在調整選取的畫重點')).toBeTruthy();
  click('刪除');
  expect(names()).toEqual([]);
  choose('方框');
  drag([300, 300]);
  expect(names()).toEqual([]);
});

it('points a scan without text to the highlighter, which straightens itself', async () => {
  await openFile('scan.pdf');
  expect(await screen.findByText(/請改用「螢光筆」直接塗/)).toBeTruthy();
  drag([61, 105], [89, 105]);
  expect(names()).toEqual([]);
  choose('螢光筆');
  drag([50, 100], [150, 104], [250, 102]);
  expect((await sent()).items).toMatchObject([{ kind: 'marker', size: 14, points: [{ x: 50 }, { x: 250 }] }]);
});

it('keeps the marks of each page, and can fix them to the page', async () => {
  await openFile();
  choose('圓圈');
  drag([100, 200], [180, 240]);
  click('下一頁');
  await screen.findByAltText('第 2 頁');
  expect(names()).toEqual([]);
  choose('畫筆');
  drag([100, 100], [120, 160], [90, 180]);
  click('復原');
  drag([200, 100], [220, 160], [190, 180]);
  fireEvent.change(screen.getByLabelText(/^下載後的記號/), { target: { value: 'fixed' } });
  const { items, fixed } = await sent();
  expect(fixed).toBe(true);
  expect(items).toMatchObject([{ kind: 'ring', page: 0, box: { x: 100, y: 200, width: 80, height: 40 } }, { kind: 'pen', page: 1, points: [{ x: 200, y: 100 }, {}, {}] }]);
});

it('works without dragging', async () => {
  await openFile();
  await waitFor(() => expect((screen.getByRole('button', { name: '整頁文字都畫' }) as HTMLButtonElement).disabled).toBe(false));
  click('整頁文字都畫');
  choose('箭頭');
  click('加入箭頭');
  fireEvent.keyDown(screen.getByRole('group', { name: /箭頭/ }), { key: 'ArrowRight' });
  const { items } = await sent();
  expect(items).toMatchObject([{ kind: 'lines', boxes: [{ width: 60 }, { width: 60 }] }, { kind: 'arrow', from: { x: 197, y: 410 } }]);
});

it('starts with the pen when the feature is handwriting', async () => {
  await openFile('lecture.pdf', 'PDF 手寫與標註');
  expect(screen.getByRole('radio', { name: '畫筆' }).getAttribute('aria-checked')).toBe('true');
});
