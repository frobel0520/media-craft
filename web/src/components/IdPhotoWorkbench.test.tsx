// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CutoutRequest, CutoutResponse } from '../lib/cutout';
import IdPhotoWorkbench from './IdPhotoWorkbench';

vi.mock('../lib/retouch-canvas', async (original) => ({
  ...(await original<object>()),
  decodeRetouchImage: async () => ({ width: 600, height: 800, close() {} }),
}));

class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage?: (event: { data: CutoutResponse }) => void;
  request?: CutoutRequest;
  stopped = false;
  constructor() { FakeWorker.all.push(this); }
  postMessage(request: CutoutRequest) { this.request = request; }
  terminate() { this.stopped = true; }
}
const worker = () => FakeWorker.all.at(-1)!;
const saved: string[] = [];

beforeEach(() => {
  FakeWorker.all = [];
  saved.length = 0;
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('ImageData', class { constructor(public data: Uint8ClampedArray, public width: number, public height: number) {} });
  const pixels = (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4), width, height });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function getContext(this: HTMLCanvasElement) {
    const nothing = () => undefined;
    return {
      canvas: this, drawImage: nothing, fillRect: nothing, clearRect: nothing, putImageData: nothing, save: nothing, restore: nothing, scale: nothing,
      createImageData: pixels, getImageData: (_x: number, _y: number, width: number, height: number) => pixels(width, height),
    } as unknown as null;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function toBlob(this: HTMLCanvasElement, done, type) {
    done(new Blob([`${this.width}x${this.height}`], { type }));
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.push(this.download); });
  URL.createObjectURL = () => 'blob:photo';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openPhoto() {
  const { container } = render(<IdPhotoWorkbench />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'me.jpg')] } });
  await screen.findByRole('button', { name: '下載 4 × 6 吋 JPEG' });
}
const pick = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const status = () => screen.getByRole('status').textContent;
const finish = () => act(async () => worker().onmessage!({ data: { alpha: new Uint8ClampedArray(600 * 800), colors: new Uint8ClampedArray(600 * 800 * 4) } }));

it('keeps the photo as it is by default, because official photos may not be edited', async () => {
  await openPhoto();
  expect(FakeWorker.all).toHaveLength(0);
  expect(screen.getByText(/請站在白牆前拍/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '下載單張 JPEG' }));
  await vi.waitFor(() => expect(saved).toEqual(['me-id.jpg']));
  fireEvent.click(await screen.findByRole('button', { name: '下載 4 × 6 吋 JPEG' }));
  await vi.waitFor(() => expect(saved).toEqual(['me-id.jpg', 'me-4x6.jpg']));
});

it('changes the background only when asked, and warns about official use', async () => {
  await openPhoto();
  pick('底色', 'white');
  expect(screen.getByText(/換過底色可能被退件/)).toBeTruthy();
  expect(worker().request!.photo).toMatchObject({ width: 600, height: 800 });
  // 還沒換好之前不能下載，免得存到原本的背景。
  expect(screen.queryByRole('button', { name: /下載/ })).toBeNull();
  await finish();
  expect(screen.getByRole('radio', { name: '擦掉背景' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '下載單張 JPEG' })).toBeTruthy();
  // 換別的顏色不必再去背一次。
  pick('底色', 'blue');
  pick('底色', 'keep');
  pick('底色', 'custom');
  expect(FakeWorker.all).toHaveLength(1);
  expect(screen.getByLabelText('顏色')).toBeTruthy();
});

it('goes back to the original background when cancelled', async () => {
  await openPhoto();
  pick('底色', 'white');
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(worker().stopped).toBe(true);
  expect(screen.getByLabelText<HTMLSelectElement>('底色').value).toBe('keep');
  expect(screen.getByRole('button', { name: '下載單張 JPEG' })).toBeTruthy();
});

it('lets the user try again when the background cannot be removed', async () => {
  await openPhoto();
  pick('底色', 'white');
  await act(async () => worker().onmessage!({ data: { error: '無法辨識主體，請改用主體更清楚的圖片' } }));
  expect(screen.getByRole('alert').textContent).toContain('無法辨識主體');
  fireEvent.click(screen.getByRole('button', { name: '重新換底色' }));
  expect(FakeWorker.all).toHaveLength(2);
  pick('底色', 'keep');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('lays out any size on 4 × 6 inch paper', async () => {
  await openPhoto();
  expect(status()).toContain('413 × 531 px');
  expect(screen.getByRole('img', { name: '4 × 6 吋排版預覽，共 8 張' })).toBeTruthy();
  pick('尺寸', '1in');
  expect(screen.getByRole('img', { name: /共 12 張/ })).toBeTruthy();
  pick('尺寸', 'custom');
  const width = screen.getByLabelText('寬（公分）');
  fireEvent.change(width, { target: { value: '4' } });
  fireEvent.blur(width);
  expect(status()).toContain('472 × 472 px');
});

it('does not shrink the frame when the size changes several times', async () => {
  await openPhoto();
  const frame = () => screen.getByRole('group', { name: /照片範圍/ }).getAttribute('style');
  const first = frame();
  for (const size of ['us', '1in', 'custom', 'us', '2in']) pick('尺寸', size);
  expect(frame()).toBe(first);
  // 自己移動過之後也一樣，會回到剛才選的位置。
  fireEvent.keyDown(screen.getByRole('group', { name: /照片範圍/ }), { key: 'ArrowDown' });
  const moved = frame();
  expect(moved).not.toBe(first);
  for (const size of ['us', '1in', '2in']) pick('尺寸', size);
  expect(frame()).toBe(moved);
});
