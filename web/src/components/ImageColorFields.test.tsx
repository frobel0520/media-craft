// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NO_ADJUSTMENT, type ColorAdjustment } from '../lib/adjust-color';
import type { ImageTask, ProcessOptions } from '../types';
import { ImageColorFields } from './ImageColorFields';

const adjusted: ColorAdjustment[] = [];
vi.mock('../lib/adjust-color', async (original) => ({
  ...(await original<object>()),
  adjustCanvas: (_: unknown, value: ColorAdjustment) => adjusted.push(value),
}));
const loaded: string[] = [];

beforeEach(() => {
  adjusted.length = loaded.length = 0;
  vi.stubGlobal('Image', class {
    naturalWidth = 1600;
    naturalHeight = 1000;
    set src(url: string) { loaded.push(url); }
    decode = async () => undefined;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function getContext(this: HTMLCanvasElement) {
    return { canvas: this, translate() {}, rotate() {}, scale() {}, drawImage() {} } as unknown as null;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const task = (id: string) => ({ id, file: new File(['x'], `${id}.jpg`), previewUrl: `blob:${id}`, crop: null }) as ImageTask;
function Fields({ open = true, tasks = [task('a'), task('b')] }) {
  const [options, setOptions] = useState({ ...NO_ADJUSTMENT, cropRatio: 'original', rotate: 90, flipH: false, flipV: false } as ProcessOptions);
  return <ImageColorFields options={options} tasks={tasks} open={open} onChange={(change) => setOptions({ ...options, ...change })} />;
}
const summary = () => document.querySelector('.fold__head .muted')!.textContent;
const last = () => adjusted.at(-1);

it('previews presets and sliders on the chosen picture', async () => {
  render(<Fields />);
  const picture = await screen.findByRole<HTMLCanvasElement>('img', { name: '調色後的圖片' });
  await vi.waitFor(() => expect(last()).toEqual(NO_ADJUSTMENT));
  // 轉 90 度後是直的，縮到最長邊 800。
  expect([picture.width, picture.height]).toEqual([500, 800]);

  fireEvent.click(screen.getByRole('radio', { name: '黑白' }));
  expect(last()).toEqual({ brightness: 0, contrast: 10, saturation: -100 });
  expect(summary()).toBe('對比 +10 · 黑白');
  fireEvent.change(screen.getByRole('slider', { name: '亮度：0' }), { target: { value: '-20' } });
  expect(last()).toEqual({ brightness: -20, contrast: 10, saturation: -100 });
  expect(screen.getAllByRole('radio').map((radio) => radio.getAttribute('aria-checked'))).toEqual(Array(4).fill('false'));

  fireEvent.change(screen.getByRole('combobox', { name: /預覽哪一張/ }), { target: { value: 'b' } });
  await vi.waitFor(() => expect(loaded).toEqual(['blob:a', 'blob:b']));
  fireEvent.click(screen.getByRole('radio', { name: '原色' }));
  expect(summary()).toBe('原色');
});

it('reads no picture until the section is open', async () => {
  const { rerender } = render(<Fields open={false} />);
  expect(screen.queryByRole('img')).toBeNull();
  expect(loaded).toEqual([]);
  rerender(<Fields open={false} tasks={[]} />);
  expect(screen.getByText('加入圖片後，這裡會顯示調色前後的比較。')).toBeDefined();
});
