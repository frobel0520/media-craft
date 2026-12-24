// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Corners } from '../lib/scan-detect';
import ScanWorkbench from './ScanWorkbench';

const FOUND: Corners = [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.1, y: 0.9 }];
const mocks = vi.hoisted(() => ({ open: vi.fn(), preview: vi.fn(), forget: vi.fn(), export: vi.fn(), close: vi.fn() }));
vi.mock('../lib/scan-job', () => ({ ScanWorker: class { open = mocks.open; preview = mocks.preview; forget = mocks.forget; export = mocks.export; close = mocks.close; } }));

const buildZip = vi.fn(async (_files: Array<{ name: string; buffer: ArrayBuffer }>) => new ArrayBuffer(8));
let saved: string[] = [];

beforeEach(() => {
  saved = [];
  let urls = 0;
  buildZip.mockClear();
  mocks.open.mockReset().mockImplementation(async (_id: number, file: File) => {
    if (file.name.startsWith('bad')) throw new Error('無法讀取這張圖片');
    return { width: 3000, height: 4000, corners: file.name.startsWith('plain') ? null : FOUND };
  });
  mocks.preview.mockReset().mockResolvedValue({ data: new Uint8ClampedArray(16), width: 2, height: 2 });
  mocks.forget.mockReset();
  mocks.close.mockReset();
  mocks.export.mockReset().mockImplementation(async (pages: unknown[], _look: unknown, as: string) =>
    (as === 'pdf' ? [null] : pages).map(() => Object.assign(new Blob(['x'], { type: as === 'pdf' ? 'application/pdf' : 'image/jpeg' }), { arrayBuffer: async () => new ArrayBuffer(1) })));
  vi.stubGlobal('ImageData', class {});
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${urls++}`, revokeObjectURL: () => undefined }));
  if (!File.prototype.arrayBuffer) File.prototype.arrayBuffer = async () => new ArrayBuffer(1);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download); });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function add(...names: string[]) {
  const files = names.map((name) => new File(['x'], name, { type: 'image/jpeg' }));
  await act(async () => void fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } }));
}
const start = async (...names: string[]) => {
  render(<ScanWorkbench wasmReady buildZip={buildZip} />);
  await add(...names);
};
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const click = (name: string | RegExp) => act(async () => void fireEvent.click(button(name)));
const pick = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const pages = () => mocks.export.mock.lastCall![0] as Array<{ file: File; corners: Corners }>;

it('straightens the page it found and saves one PDF', async () => {
  await start('note.jpg');
  expect(button('自動找邊').disabled).toBe(true);
  expect(screen.queryByRole('list', { name: '照片順序' })).toBeNull();
  pick('效果', 'mono');
  await click('下載 PDF');
  expect(mocks.export.mock.lastCall!.slice(1, 3)).toEqual([{ paper: 'auto', effect: 'mono' }, 'pdf']);
  expect(pages()[0].corners).toEqual(FOUND);
  expect(saved).toEqual(['note-scan.pdf']);
  expect(screen.getByText(/^完成 1 張/)).toBeTruthy();
});

it('lets each corner be moved, reset or widened to the whole photo', async () => {
  await start('note.jpg');
  fireEvent.keyDown(button(/^左上角/), { key: 'ArrowRight' });
  // jsdom 沒有版面，移動一格就會超過，只確認有送出新的位置。
  const image = screen.getByAltText('拍下的照片');
  image.getBoundingClientRect = () => ({ width: 500, height: 500 }) as DOMRect;
  fireEvent.keyDown(button(/^左上角/), { key: 'ArrowRight', shiftKey: true });
  expect(button(/^左上角/).style.left).toBe('12%');
  expect(button('自動找邊').disabled).toBe(false);
  await click('自動找邊');
  expect(button(/^左上角/).style.left).toBe('10%');
  await click('整張照片');
  expect(button(/^右下角/).style.left).toBe('100%');
  expect(button('整張照片').disabled).toBe(true);
});

it('asks for help when no page is found, and warns about small selections', async () => {
  await start('plain.jpg');
  expect(screen.getByText('找不到紙張的邊，請把四個點拖到紙張的角。')).toBeTruthy();
  expect(button('自動找邊').disabled).toBe(true);
  expect(screen.queryByText(/範圍太小/)).toBeNull();
  cleanup();
  mocks.open.mockResolvedValue({ width: 800, height: 600, corners: FOUND });
  await start('tiny.jpg');
  expect(screen.getByText(/範圍太小/)).toBeTruthy();
});

it('handles several pages: order, turning, removing and skipping broken files', async () => {
  await start('b.jpg', 'bad.jpg', 'a.jpg', 'plain.jpg');
  expect(screen.getByRole('alert').textContent).toBe('bad.jpg：無法讀取這張圖片');
  expect(screen.getByText('第 1／3 張')).toBeTruthy();
  await click('向右轉 90°');
  await click('依檔名排序');
  // 排序後仍在調整同一張。
  expect(screen.getByText('第 2／3 張')).toBeTruthy();
  await click('移除第 3 張');
  expect(mocks.forget).toHaveBeenLastCalledWith([4]);
  await click('下載 PDF');
  expect(pages().map(({ file }) => file.name)).toEqual(['a.jpg', 'b.jpg']);
  expect(pages()[1].corners[0]).toEqual(FOUND[3]);
  await click('調整第 1 張');
  expect(screen.getByText('第 1／2 張')).toBeTruthy();
  await click('移除第 1 張');
  expect(screen.queryByRole('button', { name: '下一張' })).toBeNull();
});

it('saves separate pictures, zipped when there are several', async () => {
  await start('a.jpg', 'a.jpg');
  pick('存成', 'jpeg');
  await click('下載全部（ZIP）');
  expect(new Set(buildZip.mock.lastCall![0].map(({ name }) => name)).size).toBe(2);
  expect(saved).toEqual(['scans.zip']);
});

it('stops at once when cancelled and reports failures', async () => {
  mocks.export.mockImplementation(() => new Promise(() => undefined));
  await start('a.jpg');
  await click('下載 PDF');
  expect(screen.getByText('處理中 0／1 張')).toBeTruthy();
  await click('取消');
  expect(mocks.close).toHaveBeenCalledOnce();
  expect(screen.getByText('已取消')).toBeTruthy();
  mocks.export.mockRejectedValue(new Error('記憶體不足，請重新整理頁面，並減少張數'));
  await click('下載 PDF');
  expect(screen.getByRole('alert').textContent).toContain('記憶體不足');
  expect(saved).toEqual([]);
});
