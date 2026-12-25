// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import FrameWorkbench from './FrameWorkbench';
import { CurrentEntry } from './ToolPane';

const sizes: string[] = [];

class FakeCanvas {
  constructor(public width: number, public height: number) {}
  getContext = () => new Proxy({}, {
    get: (_, key) => (key === 'createLinearGradient' ? () => ({ addColorStop() {} }) : () => undefined),
    set: () => true,
  });
  convertToBlob = async ({ type }: { type: string }) => {
    sizes.push(`${this.width}x${this.height} ${type}`);
    return new Blob(['x'], { type });
  };
}

beforeEach(() => {
  sizes.length = 0;
  vi.stubGlobal('OffscreenCanvas', FakeCanvas);
  vi.stubGlobal('createImageBitmap', async (file: File) => {
    if (file.name.startsWith('broken')) throw new Error('broken');
    return { width: 1000, height: 800, close() {} };
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const add = (...names: string[]) => fireEvent.change(document.querySelector('input[type=file]')!, {
  target: { files: names.map((name) => new File(['x'], name, { type: `image/${name.split('.')[1]}` })) },
});
const style = (name: RegExp) => fireEvent.click(screen.getByRole('radio', { name }));
const apply = () => fireEvent.click(screen.getByRole('button', { name: /^套用到/ }));

it('saves transparent corners as PNG and a plain border as JPEG', async () => {
  render(<FrameWorkbench />);
  add('a.jpg');
  apply();
  await screen.findByRole('button', { name: '下載 PNG' });
  style(/^邊框/);
  // 換了樣式，先前的結果就不能下載。
  expect(screen.queryByRole('button', { name: /^下載/ })).toBeNull();
  apply();
  await screen.findByRole('button', { name: '下載 JPEG' });
  expect(sizes).toEqual(['1000x800 image/png', '1064x864 image/jpeg']);
});

it('pads to a square, or another shape, without asking for anything else', async () => {
  render(<FrameWorkbench />);
  style(/^補成方形/);
  expect(screen.queryByLabelText(/^圓角：|^邊框粗細|^陰影/)).toBeNull();
  expect(screen.queryByLabelText('背景顏色')).toBeNull();
  add('a.jpg');
  apply();
  await screen.findByRole('button', { name: '下載 JPEG' });
  fireEvent.change(screen.getByLabelText('比例'), { target: { value: String(16 / 9) } });
  fireEvent.change(screen.getByLabelText('背景'), { target: { value: 'none' } });
  apply();
  await screen.findByRole('button', { name: '下載 PNG' });
  expect(sizes).toEqual(['1000x1000 image/jpeg', '1422x800 image/png']);
});

it('remembers the settings of each style', () => {
  render(<FrameWorkbench />);
  fireEvent.change(screen.getByLabelText(/^圓角：/), { target: { value: '20' } });
  style(/^圓形/);
  expect(screen.queryByLabelText(/^圓角：/)).toBeNull();
  expect(screen.getByLabelText(/^取景位置/)).toBeTruthy();
  style(/^圓角/);
  expect(screen.getByLabelText('圓角：短邊的 20%')).toBeTruthy();
});

it('only asks for the colours in use', () => {
  render(<FrameWorkbench />);
  expect(screen.queryByLabelText('邊框顏色')).toBeNull();
  style(/^背景與陰影/);
  expect(screen.getByLabelText('右下的顏色')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('背景'), { target: { value: 'color' } });
  expect(screen.getByLabelText('背景顏色')).toBeTruthy();
  expect(screen.queryByLabelText('右下的顏色')).toBeNull();
});

it('opens the style picked on the home page', () => {
  render(<CurrentEntry value={{ mode: 'circle' }}><FrameWorkbench /></CurrentEntry>);
  expect(screen.getByRole('radio', { name: /^圓形/ }).getAttribute('aria-checked')).toBe('true');
});

it('names the picture that cannot be read', async () => {
  render(<FrameWorkbench />);
  add('a.png', 'broken.png');
  apply();
  expect((await screen.findByRole('alert')).textContent).toMatch(/^broken\.png：無法讀取這張圖片/);
});
