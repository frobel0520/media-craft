// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as retouch from '../lib/retouch-canvas';
import ColorsWorkbench from './ColorsWorkbench';

/** 100 × 100 的圖：左邊藍、右邊黃，最上面 10 排透明。 */
const colorAt = (x: number, y: number) => (y < 10 ? [0, 0, 0, 0] : x < 50 ? [26, 79, 160, 255] : [255, 204, 0, 255]);
let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  vi.spyOn(retouch, 'readPhoto').mockResolvedValue({ bitmap: { width: 100, height: 100, close() {} } as ImageBitmap, type: 'image/png' });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 200, height: 200 } as DOMRect);
  // 假的畫布只記得最後一次畫的是哪個範圍。
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => {
    let from = [0, 0, 1];
    return {
      clearRect() {},
      drawImage: (_: unknown, ...at: number[]) => { from = at.length > 4 ? [at[0], at[1], 1] : [0, 0, 1]; },
      getImageData: (_x: number, _y: number, width: number, height: number) => ({
        data: new Uint8ClampedArray(Array.from({ length: width * height }, (_, index) => colorAt(from[0] + (index % width), from[1] + Math.floor(index / width))).flat()),
      }),
    };
  }) as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function open() {
  render(<ColorsWorkbench />);
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'a.png', { type: 'image/png' })] } });
  await screen.findByRole('list', { name: '主要顏色' });
}
const image = () => screen.getByRole('application');
const codes = (list: string) => {
  const found = screen.queryByRole('list', { name: list });
  return found ? within(found).getAllByRole('listitem').map((item) => item.querySelector('code')!.textContent) : [];
};
/** 圖片顯示成兩倍大，所以畫面上的位置是像素的兩倍。 */
const tap = (x: number, y: number) => {
  image().setPointerCapture = () => undefined;
  fireEvent.pointerDown(image(), { clientX: x * 2 + 1, clientY: y * 2 + 1, button: 0, pointerId: 1, pointerType: 'mouse' });
  fireEvent.pointerUp(image(), { clientX: x * 2 + 1, clientY: y * 2 + 1, button: 0, pointerId: 1, pointerType: 'mouse' });
};
const status = () => document.querySelector('.action-bar__status')!.textContent;

it('lists the main colours and copies them', async () => {
  await open();
  expect(codes('主要顏色')).toEqual(['#1A4FA0', '#FFCC00']);
  fireEvent.click(screen.getByRole('button', { name: '複製主要顏色' }));
  await vi.waitFor(() => expect(status()).toBe('已複製 2 個色碼'));
  expect(writeText).toHaveBeenCalledWith('#1A4FA0\n#FFCC00');
});

it('picks what was tapped, once, and in the chosen format', async () => {
  await open();
  tap(49, 50);
  tap(50, 50);
  tap(80, 80);
  expect(codes('選過的顏色')).toEqual(['#1A4FA0', '#FFCC00']);
  fireEvent.change(screen.getByRole('combobox', { name: '色碼格式' }), { target: { value: 'rgb' } });
  expect(codes('選過的顏色')).toEqual(['rgb(26, 79, 160)', 'rgb(255, 204, 0)']);
  fireEvent.click(screen.getAllByRole('button', { name: '複製 rgb(255, 204, 0)' })[0]);
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('rgb(255, 204, 0)'));
  fireEvent.click(screen.getByRole('button', { name: '移除 rgb(26, 79, 160)' }));
  expect(codes('選過的顏色')).toEqual(['rgb(255, 204, 0)']);
});

it('says when there is no colour to pick', async () => {
  await open();
  tap(20, 3);
  expect(status()).toBe('這裡是透明的，沒有顏色');
  expect(codes('選過的顏色')).toEqual([]);
});

it('averages the pixels nearby, leaving out transparent ones', async () => {
  await open();
  fireEvent.change(screen.getByRole('combobox', { name: '取色範圍' }), { target: { value: '5' } });
  tap(20, 10);
  tap(50, 50);
  // 5 格裡 2 格藍、3 格黃。
  expect(codes('選過的顏色')).toEqual(['#1A4FA0', '#A39A40']);
});

it('works from the keyboard', async () => {
  await open();
  fireEvent.keyDown(image(), { key: 'ArrowLeft' });
  expect(status()).toBe('#1A4FA0');
  fireEvent.keyDown(image(), { key: 'ArrowRight', shiftKey: true });
  fireEvent.keyDown(image(), { key: 'Enter' });
  expect(codes('選過的顏色')).toEqual(['#FFCC00']);
});

it('explains when copying is blocked', async () => {
  writeText.mockRejectedValue(new Error('blocked'));
  await open();
  fireEvent.click(screen.getByRole('button', { name: '複製 #FFCC00' }));
  await vi.waitFor(() => expect(status()).toBe('瀏覽器不允許複製，請直接選取色碼'));
});
