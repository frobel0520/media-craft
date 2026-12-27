// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CopyLook } from '../lib/id-copy';
import type { Corners } from '../lib/scan-detect';
import IdCopyWorkbench from './IdCopyWorkbench';

const FOUND: Corners = [{ x: 0.1, y: 0.3 }, { x: 0.9, y: 0.3 }, { x: 0.9, y: 0.68 }, { x: 0.1, y: 0.68 }];
/** 直著拍的證件。 */
const UPRIGHT: Corners = [{ x: 0.35, y: 0.1 }, { x: 0.65, y: 0.1 }, { x: 0.65, y: 0.73 }, { x: 0.35, y: 0.73 }];
const mocks = vi.hoisted(() => ({ open: vi.fn(), preview: vi.fn(), forget: vi.fn(), copy: vi.fn(), close: vi.fn() }));
vi.mock('../lib/scan-job', () => ({ ScanWorker: class { open = mocks.open; preview = mocks.preview; forget = mocks.forget; copy = mocks.copy; close = mocks.close; } }));

let saved: string[] = [];

beforeEach(() => {
  saved = [];
  let urls = 0;
  vi.useFakeTimers({ now: new Date(2026, 11, 27), toFake: ['Date'] });
  mocks.open.mockReset().mockImplementation(async (_id: number, file: File) => {
    if (file.name.startsWith('bad')) throw new Error('無法讀取這張圖片');
    if (file.name.startsWith('tiny')) return { width: 640, height: 853, corners: FOUND };
    return { width: 3000, height: 4000, corners: file.name.startsWith('plain') ? null : file.name.startsWith('upright') ? UPRIGHT : FOUND };
  });
  mocks.preview.mockReset().mockResolvedValue({ data: new Uint8ClampedArray(16), width: 2, height: 2 });
  mocks.forget.mockReset();
  mocks.close.mockReset();
  mocks.copy.mockReset().mockImplementation(async (_cards: unknown, _look: unknown, as: string) => [new Blob(['x'], { type: as === 'pdf' ? 'application/pdf' : 'image/jpeg' })]);
  vi.stubGlobal('ImageData', class {});
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${urls++}`, revokeObjectURL: () => undefined }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download); });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function add(...names: string[]) {
  const files = names.map((name) => new File(['x'], name, { type: 'image/jpeg' }));
  await act(async () => void fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } }));
}
const start = async (...names: string[]) => {
  render(<IdCopyWorkbench />);
  await add(...names);
};
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const click = (name: string | RegExp) => act(async () => void fireEvent.click(button(name)));
const set = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const sent = () => mocks.copy.mock.lastCall as [Array<{ file: File; corners: Corners }>, CopyLook, string];

it('puts the front and the back on one page with what they are for', async () => {
  await start('front.jpg', 'back.jpg');
  expect(screen.getByText('還沒寫用途，也可以直接下載')).toBeTruthy();
  set('蓋上用途', '僅供開戶使用');
  expect(screen.getByText('2 張，1 頁')).toBeTruthy();
  await click('下載 PDF');
  const [cards, look, as] = sent();
  expect(cards.map(({ file }) => file.name)).toEqual(['front.jpg', 'back.jpg']);
  expect(look).toEqual({ kind: 'card', scale: 1, sideBySide: false, effect: 'none', mark: { text: '僅供開戶使用 2026/12/27', color: '#1f2937', opacity: 35, size: 8 } });
  expect([as, saved]).toEqual(['pdf', ['id-copy.pdf']]);
  expect(screen.getByText(/^完成，/)).toBeTruthy();

  fireEvent.click(screen.getByLabelText('一起寫上今天的日期'));
  set(/^深淺/, '50');
  set('存成', 'cards');
  await click('下載 JPEG');
  expect(sent()[1].mark).toMatchObject({ text: '僅供開戶使用', opacity: 50 });
  expect([sent()[2], saved.at(-1)]).toEqual(['cards', 'id-copy.jpg']);
});

it('swaps the two sides and turns a card that was shot upright', async () => {
  await start('upright-front.jpg', 'back.jpg');
  await click('下載 PDF');
  // 左上角換成原本的左下角，就是順時針轉 90 度。
  expect(sent()[0][0]!.corners[0]).toEqual(UPRIGHT[3]);
  expect(sent()[0][1]!.corners).toEqual(FOUND);
  await click('向右轉 90°');
  await click('下載 PDF');
  expect(sent()[0][0]!.corners[0]).toEqual(UPRIGHT[2]);
  await click('把第 1 張往後移');
  await click('下載 PDF');
  expect(sent()[0].map(({ file }) => file.name)).toEqual(['back.jpg', 'upright-front.jpg']);
});

it('only offers what fits on the paper', async () => {
  await start('front.jpg', 'back.jpg');
  const order = screen.getByLabelText<HTMLSelectElement>('排列');
  set('排列', 'pairs');
  expect(screen.getByText('實際大小 · 左右排 · PDF')).toBeTruthy();
  set('印出來的大小', 'large');
  expect([order.disabled, order.value]).toEqual([true, 'stack']);
  set('證件', 'other');
  expect(screen.queryByLabelText('印出來的大小')).toBeNull();
  expect(screen.getByText('半頁以內 · 左右排 · PDF')).toBeTruthy();
  await click('下載 PDF');
  expect(sent()[1]).toMatchObject({ kind: 'other', scale: 1, sideBySide: true });
  expect(mocks.preview.mock.lastCall![2]).toEqual({ paper: 'auto', effect: 'none' });
});

it('asks for help when a card is not found or too small', async () => {
  await start('front.jpg', 'plain.jpg', 'tiny.jpg');
  expect(screen.queryByText(/找不到證件的邊/)).toBeNull();
  expect(screen.getByText(/^第 3 張裡的證件太小/)).toBeTruthy();
  await click('換下一張');
  expect(screen.getByText(/^第 2 張找不到證件的邊/)).toBeTruthy();
  expect(button('自動找邊').disabled).toBe(true);
});

it('explains files it cannot read, and how many it takes', async () => {
  await start('bad.jpg', 'front.jpg');
  expect(screen.getByText('bad.jpg：無法讀取這張圖片')).toBeTruthy();
  await add(...Array.from({ length: 8 }, (_, index) => `${index}.jpg`));
  expect(screen.getByText('最多 8 張，請分批處理')).toBeTruthy();
  await click('清空');
  expect(mocks.forget).toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: '下載 PDF' })).toBeNull();
});
