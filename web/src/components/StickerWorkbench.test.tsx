// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { StickerArt } from '../lib/sticker-render';
import StickerWorkbench from './StickerWorkbench';
import { ToolPane } from './ToolPane';

const { prepareArt, stickerFiles } = vi.hoisted(() => ({
  prepareArt: vi.fn(), stickerFiles: vi.fn(async (_stickers: Array<{ text: string }>, _cover: number, _style: unknown, _platform: { id: string }) => [{ name: 'main.png', buffer: new ArrayBuffer(1) }]),
}));
vi.mock('../lib/sticker-render', () => {
  const draw = () => document.createElement('canvas');
  return { prepareArt, stickerFiles, drawImage: draw };
});

const art = (patch: Partial<StickerArt> = {}): StickerArt => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 300;
  return { canvas, method: 'photo', opaque: false, ...patch };
};
const saved: string[] = [];

beforeEach(() => {
  saved.length = 0;
  prepareArt.mockReset().mockImplementation(async () => art());
  stickerFiles.mockClear();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.push(this.download); });
  URL.createObjectURL = () => 'blob:zip';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const buildZip = vi.fn(async () => new ArrayBuffer(2048));
const status = () => screen.getByRole('status').textContent;
const button = () => screen.getByRole<HTMLButtonElement>('button', { name: '下載 ZIP' });
const files = (...names: string[]) => names.map((name) => new File(['x'], name));
async function open(...names: string[]) {
  const { container } = render(<StickerWorkbench wasmReady buildZip={buildZip} />);
  const add = (list: File[]) => act(async () => { fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: list } }); });
  await add(files(...names));
  return add;
}

it('handles the pictures one at a time and packs them under the chosen cover', async () => {
  let running = 0;
  prepareArt.mockImplementation(async () => {
    expect(++running).toBe(1);
    await Promise.resolve();
    running--;
    return art();
  });
  const names = Array.from({ length: 8 }, (_, index) => `${index + 1}.png`);
  await open(...names);
  await vi.waitFor(() => expect(status()).toBe('8 張，可以打包'));
  fireEvent.change(screen.getByLabelText('第 2 張的文字'), { target: { value: ' 早安 ' } });
  fireEvent.change(screen.getByLabelText('主要圖片與聊天室標籤用第幾張'), { target: { value: '3' } });
  await act(async () => { fireEvent.click(button()); });
  const [stickers, cover, style, platform] = stickerFiles.mock.calls[0]!;
  expect(platform.id).toBe('line');
  expect(stickers.map(({ text }) => text)).toEqual(['', '早安', '', '', '', '', '', '']);
  expect(cover).toBe(2);
  expect(style).toEqual({ outline: 4, textColor: '#222222' });
  expect(saved).toEqual(['line-stickers.zip']);
  expect(status()).toBe('已打包 8 張貼圖，2.0 KB');
  // 文字只影響畫面，不必重新去背。
  expect(prepareArt).toHaveBeenCalledTimes(8);
});

it('says how many are missing but still lets the user download', async () => {
  await open('a.png', 'b.png');
  await vi.waitFor(() => expect(status()).toBe('LINE 一組要 8、16、24、32 或 40 張，請再加 6 張'));
  fireEvent.click(screen.getByRole('button', { name: '移除第 1 張' }));
  expect(status()).toBe('已移除第 1 張。LINE 一組要 8、16、24、32 或 40 張，請再加 7 張');
  expect(button().disabled).toBe(false);
});

it('keeps the background when the subject cannot be found, and drops files that cannot be read', async () => {
  prepareArt.mockImplementation(async (file: File, wanted: string) => {
    if (file.name === 'broken.jpg') throw new Error('無法讀取這張圖片');
    if (wanted !== 'keep') throw new Error('無法辨識主體，請改用主體更清楚的圖片');
    return art({ method: 'keep', opaque: true });
  });
  await open('plain.jpg', 'broken.jpg');
  expect(await screen.findByText('無法辨識主體，請改用主體更清楚的圖片，先保留背景')).toBeTruthy();
  await vi.waitFor(() => expect(screen.getByRole('alert').textContent).toBe('broken.jpg：無法讀取這張圖片'));
  expect(screen.getAllByLabelText(/張的文字/)).toHaveLength(1);
});

it('starts over when another way of removing the background is chosen meanwhile', async () => {
  let finish = (_: StickerArt) => undefined as void;
  prepareArt.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await open('a.png');
  fireEvent.change(screen.getByLabelText('第 1 張怎麼去背'), { target: { value: 'plain' } });
  expect(button().disabled).toBe(true);
  await act(async () => finish(art()));
  await vi.waitFor(() => expect(button().disabled).toBe(false));
  expect(prepareArt.mock.calls.map(([, wanted]) => wanted)).toEqual(['auto', 'plain']);
});

it('warns about pictures that will look bad or may be rejected', async () => {
  const tiny = document.createElement('canvas');
  tiny.width = tiny.height = 90;
  prepareArt.mockImplementation(async ({ name }: File) => (name === 'tiny.png' ? art({ canvas: tiny }) : art({ opaque: true })));
  await open('tiny.png', 'box.jpg');
  expect(await screen.findByText('圖案太小，放大後會模糊')).toBeTruthy();
  expect(await screen.findByText('背景不是透明的，上傳可能被退件')).toBeTruthy();
});

it('accepts at most 40 pictures', async () => {
  const add = await open(...Array.from({ length: 40 }, (_, index) => `${index}.png`));
  await vi.waitFor(() => expect(status()).toBe('40 張，可以打包'));
  await add(files('one-more.png'));
  expect(screen.getByRole('alert').textContent).toBe('一組最多 40 張');
});

const platform = () => screen.getByRole<HTMLSelectElement>('combobox', { name: /^用在哪裡/ });

it('follows the rules of the chosen platform', async () => {
  await open('a.png', 'b.png');
  fireEvent.change(platform(), { target: { value: 'whatsapp' } });
  await vi.waitFor(() => expect(status()).toBe('WhatsApp 一組至少 3 張，請再加 1 張'));
  expect(screen.getByText('512 × 512 WebP，每張 100 KB 以內，自動符合')).toBeTruthy();
  expect(screen.getByLabelText('貼圖組圖示用第幾張')).toBeTruthy();
  fireEvent.change(platform(), { target: { value: 'telegram' } });
  expect(status()).toBe('2 張，可以打包');
  // 沒有附加圖片就不必選。
  expect(screen.queryByRole('combobox', { name: /用第幾張$/ })).toBeNull();
  await act(async () => { fireEvent.click(button()); });
  expect(stickerFiles.mock.calls[0]![3].id).toBe('telegram');
  expect(saved).toEqual(['telegram-stickers.zip']);
  // 換平台只是重畫，不必重新去背。
  expect(prepareArt).toHaveBeenCalledTimes(2);
});

it('opens the platform that was picked on the home page', () => {
  render(<ToolPane active entry={{ mode: 'still', part: 'discord' }}><StickerWorkbench wasmReady buildZip={buildZip} /></ToolPane>);
  expect(platform().value).toBe('discord');
});
