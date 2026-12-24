// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CutoutResponse } from '../lib/cutout';
import CutoutWorkbench from './CutoutWorkbench';
import { CurrentEntry } from './ToolPane';

const sizes: Record<string, { width: number; height: number }> = { 'me.jpg': { width: 600, height: 800 }, 'beach.jpg': { width: 1200, height: 600 } };
vi.mock('../lib/retouch-canvas', async (original) => ({
  ...(await original<object>()),
  decodeRetouchImage: async ({ name }: File) => {
    if (!sizes[name]) throw new Error('這個檔案不是圖片');
    return { ...sizes[name], close() {} };
  },
}));

class FakeWorker {
  static last: FakeWorker;
  onmessage?: (event: { data: CutoutResponse }) => void;
  constructor() { FakeWorker.last = this; }
  postMessage() {}
  terminate() {}
}
const saved: Array<{ name: string; type: string; width: number; height: number; drawn: string[] }> = [];
/** 每張畫布上做過的事，用來確認存檔的內容。 */
const log = new WeakMap<HTMLCanvasElement, string[]>();

beforeEach(() => {
  saved.length = 0;
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('ImageData', class { constructor(public data: Uint8ClampedArray, public width: number, public height: number) {} });
  // 遮罩：中間一塊是主體。
  const pixels = (width: number, height: number) => {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = height / 4; y < height; y++) for (let x = width / 4; x < (width * 3) / 4; x++) data[(y * width + x) * 4 + 3] = 255;
    return { data, width, height };
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function getContext(this: HTMLCanvasElement) {
    const steps = log.get(this) ?? [];
    log.set(this, steps);
    const nothing = () => undefined;
    const ctx = {
      canvas: this, fillStyle: '', clearRect: nothing, putImageData: nothing,
      drawImage: (...values: unknown[]) => steps.push(`image ${values.slice(1).join(' ')}`),
      fillRect: () => steps.push(`fill ${ctx.fillStyle}`),
      createImageData: pixels, getImageData: (_x: number, _y: number, width: number, height: number) => pixels(width, height),
    };
    return ctx as unknown as null;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function toBlob(this: HTMLCanvasElement, done, type) {
    saved.push({ name: '', type: type!, width: this.width, height: this.height, drawn: log.get(this)! });
    done(new Blob(['x'], { type }));
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.at(-1)!.name = this.download; });
  URL.createObjectURL = () => 'blob:photo';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const pick = (value: string) => fireEvent.change(screen.getByLabelText('背景'), { target: { value } });
const status = () => screen.getByRole('status').textContent;
const choose = (label: string, name: string) => fireEvent.change(screen.getByLabelText(label), { target: { files: [new File(['x'], name, { type: 'image/jpeg' })] } });

async function openPhoto(mode?: string) {
  const { container } = render(<CurrentEntry value={mode ? { mode } : undefined}><CutoutWorkbench /></CurrentEntry>);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'me.jpg')] } });
  await screen.findByRole('button', { name: '取消' });
  await act(async () => FakeWorker.last.onmessage!({ data: { alpha: new Uint8ClampedArray(600 * 800), colors: new Uint8ClampedArray(600 * 800 * 4) } }));
}

it('saves a transparent PNG unless another background is chosen', async () => {
  await openPhoto();
  fireEvent.click(button('下載 PNG'));
  expect(saved[0]).toMatchObject({ name: 'me-cutout.png', type: 'image/png', width: 600, height: 800 });
  expect(saved[0].drawn.join()).not.toContain('fill');
  pick('color');
  fireEvent.change(screen.getByLabelText('背景顏色'), { target: { value: '#112233' } });
  fireEvent.click(button('下載 JPEG'));
  expect(saved[1]).toMatchObject({ name: 'me-background.jpg', type: 'image/jpeg', width: 600, height: 800 });
  expect(saved[1].drawn).toContain('fill #112233');
});

it('saves the cutout even while the original photo is shown', async () => {
  await openPhoto();
  fireEvent.click(button('顯示原圖'));
  fireEvent.click(button('下載 PNG'));
  // 主體、遮罩各畫一次；只畫一次就是把原圖存出去了。
  expect(saved[0].drawn).toHaveLength(2);
});

it('puts the subject on another photo, where it can be moved', async () => {
  await openPhoto('photo');
  expect(status()).toBe('請選取背景照片');
  expect(button('下載 JPEG').disabled).toBe(true);
  choose('背景照片檔案', 'beach.jpg');
  await screen.findByText('beach.jpg');
  expect(status()).toBe('1200 × 600 px');

  // 600 × 800 的照片縮成 450 × 600，靠下置中；主體是其中間的一半寬。
  const box = screen.getByRole('group', { name: /主體的位置/ });
  const style = () => [box.style.left, box.style.top, box.style.width, box.style.height].map(parseFloat).map(Math.round);
  expect(style()).toEqual([41, 25, 19, 75]);
  fireEvent.click(button('下載 JPEG'));
  expect(saved[0]).toMatchObject({ name: 'me-background.jpg', width: 1200, height: 600 });
  expect(saved[0].drawn.at(-1)).toBe('image 375 0 450 600');

  fireEvent.keyDown(box, { key: 'ArrowRight', shiftKey: true });
  expect(style()[0]).toBe(51);
  // 修正邊緣時看不到新背景，存檔仍然是換好背景、移動過的結果。
  fireEvent.click(screen.getByRole('radio', { name: '擦掉背景' }));
  expect(screen.queryByRole('group', { name: /主體的位置/ })).toBeNull();
  fireEvent.click(button('下載 JPEG'));
  expect(saved[1].drawn.at(-1)).toBe('image 495 0 450 600');
});

it('explains why a background photo cannot be used and keeps the previous one', async () => {
  await openPhoto('photo');
  choose('背景照片檔案', 'beach.jpg');
  await screen.findByText('beach.jpg');
  choose('背景照片檔案', 'broken.jpg');
  expect((await screen.findByRole('alert')).textContent).toBe('broken.jpg：這個檔案不是圖片');
  expect(screen.getByText('beach.jpg')).toBeTruthy();
  expect(button('下載 JPEG').disabled).toBe(false);
});

it('blurs the original background without cutting out again', async () => {
  await openPhoto('blur');
  expect(screen.getByLabelText<HTMLInputElement>(/模糊程度/).value).toBe('40');
  fireEvent.click(button('下載 JPEG'));
  // 主體、遮罩，再墊上模糊的背景。
  expect(saved[0].drawn).toEqual(['image 0 0', 'image 0 0', 'image 0 0 600 800']);
});
