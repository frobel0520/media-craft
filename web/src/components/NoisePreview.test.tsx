// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_IMAGE_SETTINGS } from '../lib/image-settings';
import type { ImageTask } from '../types';
import { NoisePreview } from './NoisePreview';

const areas: [number, { x: number; y: number; width: number; height: number }][] = [];
let level = 10;
vi.mock('../lib/photo-noise', async (original) => ({
  ...(await original<object>()),
  measureNoise: () => new Float32Array(1),
  noiseLevel: () => level,
  denoiseArea: (_: unknown, __: unknown, denoise: number, area: (typeof areas)[number][1]) => { areas.push([denoise, area]); return {}; },
}));
let size = { naturalWidth: 2000, naturalHeight: 1000 };

beforeEach(() => {
  areas.length = 0;
  level = 10;
  size = { naturalWidth: 2000, naturalHeight: 1000 };
  vi.stubGlobal('Image', class { naturalWidth = size.naturalWidth; naturalHeight = size.naturalHeight; src = ''; decode = async () => undefined; });
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => { run(); return 0; });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function getContext(this: HTMLCanvasElement) {
    return { canvas: this, translate() {}, rotate() {}, scale() {}, drawImage() {}, putImageData() {} } as unknown as null;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const task = { id: 'a', file: new File(['x'], 'a.jpg'), previewUrl: 'blob:a', crop: null } as ImageTask;
const show = (change = {}) => render(<NoisePreview task={task} options={{ ...DEFAULT_IMAGE_SETTINGS, denoise: 50, ...change }} />);
const last = () => areas.at(-1);

it('shows the middle of the picture at full size and moves with the keyboard and by dragging', async () => {
  show();
  const stage = await screen.findByRole('application', { name: /原尺寸的一小塊/ });
  // 畫面先出現，才開始算。
  await vi.waitFor(() => expect(last()).toEqual([50, { x: 760, y: 350, width: 480, height: 300 }]));
  expect(screen.getByText('原尺寸，拖曳看別的地方')).toBeTruthy();
  fireEvent.keyDown(stage, { key: 'ArrowRight' });
  expect(last()![1]).toMatchObject({ x: 1000, y: 350 });
  for (let i = 0; i < 9; i++) fireEvent.keyDown(stage, { key: 'ArrowUp' });
  expect(last()![1]).toMatchObject({ x: 1000, y: 0 });

  // 畫面上是原尺寸的一半，手指移動 1 px 等於圖片的 2 px。
  stage.setPointerCapture = () => undefined;
  stage.getBoundingClientRect = () => ({ width: 240, height: 150 }) as DOMRect;
  fireEvent.pointerDown(stage, { button: 0, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(stage, { clientX: 150, clientY: 60 });
  expect(last()![1]).toMatchObject({ x: 900, y: 80 });
  fireEvent.pointerUp(stage);
  fireEvent.pointerMove(stage, { clientX: 0, clientY: 0 });
  expect(last()![1]).toMatchObject({ x: 900, y: 80 });
});

it('follows the output size, and has nothing to move when the whole picture fits', async () => {
  show({ sizeMode: 'longest', sizeValue: 400 });
  await screen.findByRole('img', { name: '去雜訊後的圖片' });
  await vi.waitFor(() => expect(last()).toEqual([50, { x: 0, y: 0, width: 400, height: 200 }]));
  expect(screen.queryByRole('application')).toBeNull();
  expect(screen.queryByRole('status')).toBeNull();
});

it('says so when there is hardly any noise', async () => {
  level = 0.8;
  show();
  expect((await screen.findByRole('status')).textContent).toBe('這張圖片的雜訊很少，不處理也可以。');
});
