// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WatermarkWorkbench } from './WatermarkWorkbench';

vi.mock('../lib/wasm-url', () => ({ currentWasmUrl: () => 'test.wasm' }));
vi.mock('../lib/wasm-client', () => ({
  // 測試檔案的內容就是拍攝時間；「x」是沒有紀錄。
  MediaWasmEngine: { load: async () => ({ inspectImage: (bytes: Uint8Array) => ({ dateTime: new TextDecoder().decode(bytes).replace('x', '') || null }) }) },
}));

const saved: string[] = [];
vi.mock('../lib/save-file', () => ({ saveFile: (file: File) => saved.push(file.name) }));

const drawn: Array<[source: unknown, ...numbers: number[]]> = [];
const texts: string[] = [];
const closed: string[] = [];

class FakeCanvas {
  constructor(public width: number, public height: number) {}
  getContext() {
    return {
      save() {}, restore() {}, translate() {}, rotate() {},
      measureText: () => ({ width: 100 }),
      fillText: (text: string) => texts.push(text),
      drawImage: (...call: (typeof drawn)[number]) => drawn.push(call),
    };
  }
  convertToBlob = async ({ type }: { type: string }) => new Blob([new Uint8Array(2048)], { type });
}

beforeEach(() => {
  saved.length = drawn.length = texts.length = closed.length = 0;
  vi.stubGlobal('OffscreenCanvas', FakeCanvas);
  vi.stubGlobal('createImageBitmap', async (file: File) => {
    if (file.name.startsWith('broken')) throw new Error('broken');
    const [width, height] = file.name.startsWith('logo') ? [400, 100] : [1000, 800];
    return { name: file.name, width, height, close: () => closed.push(file.name) };
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  render(<WatermarkWorkbench />);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const pick = (input: Element, ...names: string[]) => fireEvent.change(input, {
  target: { files: names.map((name) => new File(['x'], name, { type: `image/${name.split('.')[1]}` })) },
});
const photos = () => document.querySelector('input[type=file]')!;
const apply = () => screen.getByRole<HTMLButtonElement>('button', { name: /^下載(圖片|全部)/ });
const useImage = () => fireEvent.click(screen.getByRole('radio', { name: /圖片或商標/ }));

it('puts the logo on every photo at the chosen size and position', async () => {
  pick(photos(), 'a.png', 'b.png');
  useImage();
  expect(apply().disabled).toBe(true);
  expect(screen.getByText('請選取圖片或商標')).toBeTruthy();
  pick(screen.getByLabelText('圖片或商標檔案'), 'logo.png');
  await screen.findByText('logo.png · 400 × 100');
  fireEvent.change(screen.getByLabelText(/^圖片大小/), { target: { value: '50' } });
  fireEvent.click(apply());
  await screen.findByText('完成 2 張');
  expect(saved).toEqual(['watermarked-images.zip']);
  // 短邊 800 的 50% 是 400，長寬比維持 4:1，並以中心點為準繪製。
  const stamps = drawn.filter(([source]) => (source as { name?: string }).name === 'logo.png');
  expect(stamps.map(([, ...numbers]) => numbers)).toEqual([[-200, -50, 400, 100], [-200, -50, 400, 100]]);
  expect(texts).toEqual([]);
  expect(closed).not.toContain('logo.png');
});

it('explains files that cannot be used and keeps the previous logo', async () => {
  pick(photos(), 'a.png');
  useImage();
  const input = screen.getByLabelText('圖片或商標檔案');
  pick(input, 'logo.png');
  await screen.findByText('logo.png · 400 × 100');
  pick(input, 'broken.png');
  expect((await screen.findByRole('alert')).textContent).toMatch(/^broken\.png：無法讀取這張圖片/);
  pick(input, 'logo.gif');
  expect(screen.getByRole('alert').textContent).toMatch(/支援 PNG、SVG、JPEG、WebP/);
  expect(screen.getByText('logo.png · 400 × 100')).toBeTruthy();
  expect(apply().disabled).toBe(false);
  pick(input, 'logo2.png');
  await screen.findByText('logo2.png · 400 × 100');
  // 畫面更新之後才會釋放舊圖。
  await waitFor(() => expect(closed).toContain('logo.png'));
});

it('waits for a replacement logo before applying', async () => {
  pick(photos(), 'a.png');
  useImage();
  const input = screen.getByLabelText('圖片或商標檔案');
  pick(input, 'logo.png');
  await screen.findByText('logo.png · 400 × 100');
  pick(input, 'logo2.png');
  expect(apply().disabled).toBe(true);
  await screen.findByText('logo2.png · 400 × 100');
  expect(apply().disabled).toBe(false);
});

it('keeps text and logo settings when switching between them', async () => {
  pick(photos(), 'a.png');
  fireEvent.change(screen.getByLabelText('浮水印文字'), { target: { value: '測試' } });
  useImage();
  fireEvent.click(screen.getByRole('radio', { name: /^文字/ }));
  expect(screen.getByLabelText<HTMLInputElement>('浮水印文字').value).toBe('測試');
  fireEvent.click(apply());
  await screen.findByText('完成 1 張');
  expect(texts).toEqual(['測試']);
});

const photo = (name: string, taken = 'x') => new File([taken], name, { type: 'image/jpeg' });
const useDates = () => fireEvent.click(screen.getByRole('radio', { name: /拍攝日期/ }));

it('stamps every photo with its own date', async () => {
  fireEvent.change(photos(), { target: { files: [photo('a.jpg', '2026:12:25 14:03:22'), photo('b.jpg', '2025:01:02 09:10:11')] } });
  useDates();
  await screen.findByText(/2025\/01\/02/);
  fireEvent.change(screen.getByRole('combobox', { name: '日期格式' }), { target: { value: 'chinese' } });
  fireEvent.click(screen.getByRole('checkbox', { name: '加上時間' }));
  fireEvent.click(apply());
  await screen.findByText('完成 2 張');
  expect(texts).toEqual(['2026年12月25日 14:03', '2025年1月2日 09:10']);
});

it('asks for a date when a photo has none', async () => {
  fireEvent.change(photos(), { target: { files: [photo('a.jpg', '2026:12:25 14:03:22'), photo('shot.jpg')] } });
  useDates();
  expect(await screen.findByText('1 張沒有拍攝日期，請填日期或移除')).toBeTruthy();
  expect(apply().disabled).toBe(true);
  fireEvent.change(screen.getByLabelText(/^沒有拍攝日期的 1 張要用/), { target: { value: '2024-02-29' } });
  fireEvent.click(apply());
  await screen.findByText('完成 2 張');
  expect(texts).toEqual(['2026/12/25', '2024/02/29']);
});

it('keeps the date settings apart from the text watermark', async () => {
  pick(photos(), 'a.png');
  fireEvent.change(screen.getByLabelText('浮水印文字'), { target: { value: '測試' } });
  useDates();
  expect(screen.queryByLabelText('浮水印文字')).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: /^文字/ }));
  expect(screen.getByLabelText<HTMLInputElement>('浮水印文字').value).toBe('測試');
});
