// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { describeLook, PLAIN_LOOK, type PictureLook } from '../lib/picture-look';
import type { ImageTask, ProcessOptions } from '../types';
import { ImageColorFields, ImageSharpenFields, ImageSketchFields } from './ImageColorFields';

const adjusted: PictureLook[] = [];
vi.mock('../lib/picture-look', async (original) => ({
  ...(await original<object>()),
  applyLook: (_: unknown, value: PictureLook) => adjusted.push(value),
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
function Fields({ open = true, tasks = [task('a'), task('b')], sharpen = false, sketch = false }) {
  const [options, setOptions] = useState({ ...PLAIN_LOOK, cropRatio: 'original', rotate: 90, flipH: false, flipV: false } as ProcessOptions);
  const Section = sketch ? ImageSketchFields : sharpen ? ImageSharpenFields : ImageColorFields;
  return <Section title="調色" value={describeLook(options)} options={options} tasks={tasks} open={open} onChange={(change) => setOptions({ ...options, ...change })} />;
}
const summary = () => document.querySelector('.fold__head .muted')!.textContent;
const last = () => adjusted.at(-1);

it('previews presets and sliders on the chosen picture', async () => {
  render(<Fields />);
  const picture = await screen.findByRole<HTMLCanvasElement>('img', { name: '調色後的圖片' });
  await vi.waitFor(() => expect(last()).toEqual(PLAIN_LOOK));
  // 轉 90 度後是直的，縮到最長邊 800。
  expect([picture.width, picture.height]).toEqual([500, 800]);

  fireEvent.click(screen.getByRole('radio', { name: '黑白' }));
  expect(last()).toEqual({ ...PLAIN_LOOK, contrast: 10, saturation: -100 });
  expect(summary()).toBe('對比 +10 · 黑白');
  fireEvent.change(screen.getByRole('slider', { name: '亮度：0' }), { target: { value: '-20' } });
  expect(last()).toEqual({ ...PLAIN_LOOK, brightness: -20, contrast: 10, saturation: -100 });
  expect(screen.getAllByRole('radio').map((radio) => radio.getAttribute('aria-checked'))).toEqual(Array(7).fill('false'));

  fireEvent.change(screen.getByRole('slider', { name: '色溫：0' }), { target: { value: '40' } });
  fireEvent.click(screen.getByRole('checkbox', { name: /負片/ }));
  expect(last()).toMatchObject({ warmth: 40, negative: true });
  expect(summary()).toBe('負片 · 亮度 −20 · 對比 +10 · 黑白 · 偏暖 40');
  fireEvent.click(screen.getByRole('checkbox', { name: /負片/ }));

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
  expect(loaded).toEqual([]);
});

it('previews the sharpness on its own', async () => {
  render(<Fields sharpen tasks={[task('a')]} />);
  await screen.findByRole('img', { name: '調色後的圖片' });
  expect(screen.queryByRole('radio')).toBeNull();
  fireEvent.change(screen.getByRole('slider', { name: '銳利度：0' }), { target: { value: '30' } });
  await vi.waitFor(() => expect(last()).toEqual({ ...PLAIN_LOOK, sharpen: 30 }));
  // 只有一張時不必選要看哪一張。
  expect(screen.queryByRole('combobox')).toBeNull();
});

it('draws the preview in the chosen style, and hides the strength when it is off', async () => {
  render(<Fields sketch tasks={[task('a')]} />);
  await screen.findByRole('img', { name: '調色後的圖片' });
  expect(screen.queryByRole('slider', { name: /^濃淡/ })).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: '線稿' }));
  expect(screen.getByRole('img', { name: '素描的圖片' })).toBeTruthy();
  fireEvent.change(screen.getByRole('slider', { name: '濃淡：50' }), { target: { value: '80' } });
  await vi.waitFor(() => expect(last()).toEqual({ ...PLAIN_LOOK, sketch: 'line', sketchDepth: 80 }));
});
