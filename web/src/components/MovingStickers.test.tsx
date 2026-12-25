// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MovingArt } from '../lib/sticker-moving';
import StickerWorkbench from './StickerWorkbench';

const { prepareMoving, movingStickerFiles, saved } = vi.hoisted(() => ({ prepareMoving: vi.fn(), movingStickerFiles: vi.fn(), saved: [] as File[] }));
vi.mock('../lib/save-file', () => ({ saveFile: (file: File) => saved.push(file) }));
vi.mock('../lib/sticker-moving', async (original) => {
  const draw = () => document.createElement('canvas');
  return { ...(await original<typeof import('../lib/sticker-moving')>()), prepareMoving, movingStickerFiles, drawMovingFrame: draw };
});
vi.mock('../lib/sticker-render', async (original) => ({ ...(await original<typeof import('../lib/sticker-render')>()), drawImage: () => document.createElement('canvas') }));

const art = (file: File): MovingArt => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 300;
  const moving = /gif|mp4/.test(file.name);
  return { frames: moving ? Array<HTMLCanvasElement>(12).fill(canvas) : [canvas], method: 'plain', opaque: false, seconds: moving ? 1 : null, duration: moving ? 6.04 : 0 };
};

beforeEach(() => {
  saved.length = 0;
  prepareMoving.mockReset().mockImplementation(async (file: File) => art(file));
  movingStickerFiles.mockReset().mockResolvedValue([{ name: 'main.png', blob: new Blob(['x']) }]);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function open(...names: string[]) {
  render(<StickerWorkbench wasmReady buildZip={vi.fn()} />);
  fireEvent.click(screen.getByRole('radio', { name: /會動的貼圖/ }));
  const input = [...document.querySelectorAll<HTMLInputElement>('input[type=file]')].find((element) => element.accept.includes('gif'))!;
  await act(async () => { fireEvent.change(input, { target: { files: names.map((name) => new File(['x'], name)) } }); });
}
const status = () => screen.getByRole('status').textContent;
const button = () => screen.getByRole<HTMLButtonElement>('button', { name: '下載 ZIP' });

it('gives pictures a motion and packs a set with the chosen settings', async () => {
  await open(...Array.from({ length: 7 }, (_, index) => `${index + 1}.png`), 'wave.gif');
  await vi.waitFor(() => expect(status()).toBe('8 張，可以打包'));
  fireEvent.change(screen.getByLabelText('第 2 張的動作'), { target: { value: 'spin' } });
  fireEvent.change(screen.getByLabelText('第 8 張的文字'), { target: { value: ' 掰掰 ' } });
  fireEvent.change(screen.getByRole('combobox', { name: /動作速度/ }), { target: { value: 'fast' } });
  fireEvent.change(screen.getByLabelText('播放次數'), { target: { value: 'once' } });
  // GIF 自己會動，不必選動作。
  expect(screen.queryByLabelText('第 8 張的動作')).toBeNull();
  await act(async () => { fireEvent.click(button()); });
  const [stickers, cover, , options] = movingStickerFiles.mock.calls[0]!;
  expect(stickers.map(({ motion, text }: { motion: string; text: string }) => [motion, text]).filter((_: unknown, index: number) => index === 1 || index === 7)).toEqual([['spin', ''], ['bounce', '掰掰']]);
  expect([cover, options]).toEqual([0, { speed: 'fast', repeat: false }]);
  expect(saved.map(({ name }) => name)).toEqual(['line-animated-stickers.zip']);
  expect(status()).toMatch(/^已打包 8 張會動的貼圖/);
  expect(prepareMoving).toHaveBeenCalledTimes(8);
});

it('reads another part of a clip again and stops the work that is no longer needed', async () => {
  await open('walk.mp4');
  const length = await screen.findByLabelText<HTMLInputElement>('長度（秒）');
  expect(length.value).toBe('4');
  const signals: AbortSignal[] = [];
  prepareMoving.mockImplementation((file: File, _wanted, _clip, _engine, signal: AbortSignal) => new Promise((resolve, reject) => {
    signals.push(signal);
    signal.addEventListener('abort', () => reject(signal.reason));
    if (signals.length === 2) resolve(art(file));
  }));
  await act(async () => { fireEvent.change(screen.getByLabelText('開始（秒）'), { target: { value: '3' } }); });
  // 從第 3 秒開始只剩 3 秒；重新取格時欄位還在。
  expect(screen.getByLabelText<HTMLInputElement>('長度（秒）').value).toBe('3');
  expect(button().disabled).toBe(true);
  await act(async () => { fireEvent.change(screen.getByLabelText('長度（秒）'), { target: { value: '2' } }); });
  await vi.waitFor(() => expect(button().disabled).toBe(false));
  expect(signals.map(({ aborted }) => aborted)).toEqual([true, false]);
  expect(prepareMoving.mock.calls.map(([, , clip]) => clip)).toEqual(
    [{ start: 0, length: null }, { start: 3, length: null }, { start: 3, length: 2 }].map((clip) => ({ ...clip, longest: 4, side: 340 })),
  );
});

it('reads only the clips again when the platform changes', async () => {
  await open('a.png', 'walk.mp4', 'b.png');
  await vi.waitFor(() => expect(button().disabled).toBe(false));
  const platform = screen.getByRole('combobox', { name: /^用在哪裡/ });
  await act(async () => { fireEvent.change(platform, { target: { value: 'telegram' } }); });
  await vi.waitFor(() => expect(status()).toBe('3 張，可以打包'));
  expect(prepareMoving.mock.calls.slice(3).map(([file, , clip]) => [file.name, clip])).toEqual([['walk.mp4', { start: 0, length: null, longest: 3, side: 440 }]]);
  expect(screen.getByLabelText<HTMLInputElement>('長度（秒）').value).toBe('3');
  // Telegram 一直重複播放，也沒有附加圖片。
  expect(screen.queryByLabelText('播放次數')).toBeNull();
  expect(screen.queryByRole('combobox', { name: /用第幾張$/ })).toBeNull();
  await act(async () => { fireEvent.click(button()); });
  expect(movingStickerFiles.mock.calls[0]![4].id).toBe('telegram');
  expect(saved.map(({ name }) => name)).toEqual(['telegram-video-stickers.zip']);
});

it('does not start over when only the text changes', async () => {
  let finish = () => undefined as void;
  prepareMoving.mockImplementation((file: File) => new Promise((resolve) => { finish = () => resolve(art(file)); }));
  await open('a.png');
  fireEvent.change(screen.getByLabelText('第 1 張的文字'), { target: { value: '嗨' } });
  await act(async () => finish());
  await vi.waitFor(() => expect(button().disabled).toBe(false));
  expect(prepareMoving).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText<HTMLInputElement>('第 1 張的文字').value).toBe('嗨');
});

it('can stop packing, and explains what went wrong', async () => {
  await open('a.png');
  await vi.waitFor(() => expect(button().disabled).toBe(false));
  movingStickerFiles.mockImplementationOnce((...args: unknown[]) => new Promise((_, reject) => {
    const signal = args.at(-1) as AbortSignal;
    signal.addEventListener('abort', () => reject(signal.reason));
  }));
  await act(async () => { fireEvent.click(button()); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '取消' })); });
  expect(status()).toMatch(/^已取消/);
  movingStickerFiles.mockRejectedValueOnce(new Error('01.png：畫面太複雜，檔案超過上限'));
  await act(async () => { fireEvent.click(button()); });
  expect(screen.getByRole('alert').textContent).toBe('01.png：畫面太複雜，檔案超過上限');
});
