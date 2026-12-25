// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import FrameWorkbench from './FrameWorkbench';
import { CurrentEntry } from './ToolPane';

const saved: string[] = [];
vi.mock('../lib/save-file', () => ({ saveFile: (file: File) => saved.push(file.name) }));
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
  sizes.length = saved.length = 0;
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
const download = async () => {
  fireEvent.click(screen.getByRole('button', { name: /^下載/ }));
  await screen.findByText(/^完成/);
};

it('saves transparent corners as PNG and a plain border as JPEG', async () => {
  render(<FrameWorkbench />);
  add('a.jpg');
  await download();
  // 設定沒改就不重做；換了樣式才重做。
  await download();
  style(/^邊框/);
  expect(screen.queryByText(/^完成/)).toBeNull();
  await download();
  expect(saved).toEqual(['a-frame.png', 'a-frame.png', 'a-frame.jpg']);
  expect(sizes).toEqual(['1000x800 image/png', '1064x864 image/jpeg']);
});

it('pads to a square, or another shape, without asking for anything else', async () => {
  render(<FrameWorkbench />);
  add('a.jpg');
  style(/^補成方形/);
  expect(screen.queryByLabelText(/^圓角：|^邊框粗細|^陰影/)).toBeNull();
  expect(screen.queryByLabelText('背景顏色')).toBeNull();
  await download();
  fireEvent.change(screen.getByLabelText('比例'), { target: { value: String(16 / 9) } });
  fireEvent.change(screen.getByLabelText('背景'), { target: { value: 'none' } });
  await download();
  expect(sizes).toEqual(['1000x1000 image/jpeg', '1422x800 image/png']);
});

it('remembers the settings of each style', () => {
  render(<FrameWorkbench />);
  // 選圖片之前沒有東西可以調，不顯示設定。
  expect(screen.queryByLabelText(/^圓角：/)).toBeNull();
  add('a.jpg');
  fireEvent.change(screen.getByLabelText(/^圓角：/), { target: { value: '20' } });
  style(/^圓形/);
  expect(screen.queryByLabelText(/^圓角：/)).toBeNull();
  expect(screen.getByLabelText(/^取景位置/)).toBeTruthy();
  style(/^圓角/);
  expect(screen.getByLabelText('圓角：短邊的 20%')).toBeTruthy();
});

it('shows what the style is about and folds the rest', () => {
  render(<FrameWorkbench />);
  add('a.jpg');
  const folded = (name: RegExp | string) => !!screen.getByLabelText(name).closest('details');
  expect([folded(/^圓角/), folded(/^邊框粗細/), folded('背景')]).toEqual([false, true, true]);
  const others = () => screen.getByText('其他調整').parentElement!.textContent;
  expect(others()).toBe('其他調整邊框、背景、留白、陰影、尺寸');
  fireEvent.change(screen.getByLabelText('陰影'), { target: { value: 'soft' } });
  expect(others()).toBe('其他調整已改：陰影');
  style(/^邊框/);
  expect([folded(/^圓角/), folded(/^邊框粗細/), folded('邊框顏色')]).toEqual([true, false, false]);
  style(/^背景與陰影/);
  expect([folded('背景'), folded('陰影'), folded('最長邊')]).toEqual([false, false, true]);
});

it('only asks for the colours in use', () => {
  render(<FrameWorkbench />);
  add('a.jpg');
  expect(screen.queryByLabelText('邊框顏色')).toBeNull();
  style(/^背景與陰影/);
  expect(screen.getByLabelText('右下的顏色')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('背景'), { target: { value: 'color' } });
  expect(screen.getByLabelText('背景顏色')).toBeTruthy();
  expect(screen.queryByLabelText('右下的顏色')).toBeNull();
});

it('opens the style picked on the home page', () => {
  render(<CurrentEntry value={{ mode: 'circle' }}><FrameWorkbench /></CurrentEntry>);
  add('a.jpg');
  expect(screen.getByRole('radio', { name: /^圓形/ }).getAttribute('aria-checked')).toBe('true');
});

it('names the picture that cannot be read', async () => {
  render(<FrameWorkbench />);
  add('a.png', 'broken.png');
  fireEvent.click(screen.getByRole('button', { name: '下載全部（ZIP）' }));
  expect((await screen.findByRole('alert')).textContent).toMatch(/^broken\.png：無法讀取這張圖片/);
});
