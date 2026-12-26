// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { KeyRequest } from '../lib/video-key';
import type { VideoInfo } from '../lib/video-problem';
import type { VideoRunResult } from '../lib/video-runner';
import { ToolPane } from './ToolPane';
import VideoKey from './VideoKey';

const { detectFastFormats, inspectVideo, keyVideo, findScreen, decodeImage, paint } = vi.hoisted(() => ({
  detectFastFormats: vi.fn(), inspectVideo: vi.fn(), keyVideo: vi.fn(), findScreen: vi.fn(), decodeImage: vi.fn(), paint: vi.fn(),
}));
vi.mock('../lib/video-compress', async (original) => ({ ...(await original<object>()), detectFastFormats }));
vi.mock('../lib/video-fast', () => ({ inspectVideo }));
vi.mock('../lib/video-key', () => ({ keyVideo, findScreen }));
vi.mock('../lib/video-key-draw', () => ({ KeyPainter: class { paint = paint; } }));
vi.mock('../lib/decode-image', () => ({ decodeImage }));
vi.mock('../lib/video-merge', () => ({ videoThumbnail: vi.fn(), drawFilmstrip: vi.fn() }));

const info: VideoInfo = { codec: 'avc', decodable: true, hasAudio: true, audioDecodable: true, width: 1280, height: 720, durationSec: 12 };
const made: VideoRunResult = {
  blob: new Blob(['video']), url: 'blob:made', fileName: 'me-background.mp4', byteLength: 2048, mimeType: 'video/mp4', durationMs: 1, outputWidth: 1280, outputHeight: 720,
};
const close = vi.fn();

beforeEach(() => {
  detectFastFormats.mockReset().mockResolvedValue(new Set(['mp4-h264', 'webm-vp9']));
  inspectVideo.mockReset().mockImplementation(async (file: File) => (file.name.startsWith('quiet') ? { ...info, hasAudio: false, audioDecodable: false } : info));
  findScreen.mockReset().mockResolvedValue({ color: [24, 176, 64], strength: 12 });
  keyVideo.mockReset().mockResolvedValue(made);
  decodeImage.mockReset().mockResolvedValue({ width: 100, height: 50, close });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:any', revokeObjectURL: vi.fn() }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settle = () => vi.waitFor(() => expect(status()).not.toMatch(/正在讀取/));
const status = () => document.querySelector('.action-bar [role=status]')?.textContent ?? '';
const build = () => screen.getByRole<HTMLButtonElement>('button', { name: '產生影片' });
const request = () => keyVideo.mock.lastCall![0] as KeyRequest;
async function open(name = 'me.mp4') {
  render(<ToolPane active><VideoKey /></ToolPane>);
  await act(async () => undefined);
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], name, { type: 'video/mp4' })] } });
  await vi.waitFor(() => expect(status()).not.toBe(''));
  await settle();
}
async function addBack(name: string, type: string) {
  await act(async () => { fireEvent.change(screen.getByLabelText('背景檔案'), { target: { files: [new File(['x'], name, { type })] } }); });
  await settle();
}
async function make() {
  await act(async () => { fireEvent.click(build()); });
  await screen.findByRole('link', { name: /^下載/ });
}

it('finds the screen by itself and asks for a background', async () => {
  await open();
  expect(status()).toBe('請選取背景圖片或影片');
  expect(build().disabled).toBe(true);
  expect(screen.getByText('去除強度：12%')).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>('布幕顏色').value).toBe('#18b040');
  await addBack('beach.png', 'image/png');
  await make();
  expect(request()).toMatchObject({
    back: { kind: 'picture', file: { name: 'beach.png' } }, size: { width: 1280, height: 720 }, look: { color: [24, 176, 64], strength: 12 }, volume: 1, backVolume: 0, formatId: 'mp4-h264',
  });
  expect(screen.getByRole<HTMLAnchorElement>('link', { name: '下載 MP4' }).download).toBe('me-background.mp4');
});

it('plays a background video under the sound of the first one', async () => {
  await open();
  await addBack('sea.mp4', 'video/mp4');
  fireEvent.change(screen.getByRole('combobox', { name: /^聲音/ }), { target: { value: 'both' } });
  fireEvent.change(screen.getByLabelText(/背景影片的音量/), { target: { value: '50' } });
  await make();
  expect(request()).toMatchObject({ back: { kind: 'video' }, volume: 1, backVolume: 0.5 });
  // 換成單一顏色之後就沒有背景的聲音。
  fireEvent.click(screen.getByRole('radio', { name: /單一顏色/ }));
  await make();
  expect(request()).toMatchObject({ back: { kind: 'color', color: '#ffffff' }, backVolume: 0 });
});

it('writes WebM when the background stays transparent', async () => {
  await open('quiet.mp4');
  fireEvent.click(screen.getByRole('radio', { name: /透明/ }));
  expect(screen.queryByRole('combobox', { name: /^輸出格式/ })).toBeNull();
  await make();
  expect(request()).toMatchObject({ back: { kind: 'none' }, formatId: 'webm-vp9', volume: 0 });
  // 接著處理的工具不會保留透明。
  expect(screen.queryByRole('button', { name: '接著處理' })).toBeNull();
});

it('explains when this browser cannot write a transparent video', async () => {
  detectFastFormats.mockResolvedValue(new Set(['mp4-h264']));
  await open();
  fireEvent.click(screen.getByRole('radio', { name: /透明/ }));
  expect(status()).toMatch(/不能輸出透明的影片/);
  expect(build().disabled).toBe(true);
});

it('asks for the colour when it finds no screen', async () => {
  findScreen.mockResolvedValue(null);
  await open();
  expect(screen.getByText(/找不到綠色或藍色的布幕/)).toBeTruthy();
  const pick = screen.getByRole('button', { name: '從畫面點選' });
  expect(pick.getAttribute('aria-pressed')).toBe('true');
  const canvas = document.querySelector('canvas')!;
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: canvas.width, height: canvas.height }) as DOMRect;
  const getImageData = vi.fn(() => ({ data: new Uint8ClampedArray(100).map((_, index) => [30, 160, 200, 255][index % 4]!) }));
  vi.spyOn(canvas, 'getContext').mockReturnValue({ getImageData, resetTransform: () => undefined } as never);
  fireEvent.pointerDown(canvas, { clientX: 50, clientY: 40, button: 0 });
  expect(getImageData).toHaveBeenCalled();
  expect(screen.getByLabelText<HTMLInputElement>('布幕顏色').value).toBe('#1ea0c8');
  expect(pick.getAttribute('aria-pressed')).toBe('false');
  // 選好之後才開始去背。
  expect(paint.mock.lastCall![5]).toBeUndefined();
});

it('goes back to the colour it found', async () => {
  await open();
  expect(screen.queryByRole('button', { name: '回到自動判斷' })).toBeNull();
  fireEvent.change(screen.getByLabelText('布幕顏色'), { target: { value: '#ff0000' } });
  fireEvent.click(screen.getByRole('button', { name: '回到自動判斷' }));
  expect(screen.getByLabelText<HTMLInputElement>('布幕顏色').value).toBe('#18b040');
});

it('moves the person by dragging, and puts them back', async () => {
  await open();
  const canvas = document.querySelector('canvas')!;
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 200 }) as DOMRect;
  canvas.setPointerCapture = vi.fn();
  vi.spyOn(canvas, 'getContext').mockReturnValue(null);
  fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 100, clientY: 100, button: 0 });
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 180, clientY: 90 });
  fireEvent.pointerUp(canvas, { pointerId: 1 });
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 300, clientY: 90 });
  expect(screen.getByText('100% · 左右 +20% · 上下 -5%')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '放回原位' }));
  expect(screen.getByText('靠下置中，和畫面一樣高')).toBeTruthy();
});

it('says why a file cannot be used', async () => {
  inspectVideo.mockResolvedValue(null);
  render(<ToolPane active><VideoKey /></ToolPane>);
  await act(async () => undefined);
  await act(async () => { fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'old.mp4', { type: 'video/mp4' })] } }); });
  expect((await screen.findByRole('alert')).textContent).toMatch(/old\.mp4：這個瀏覽器讀不到這部影片/);
});

it('stops when cancelled', async () => {
  const stop = vi.fn();
  keyVideo.mockImplementationOnce(({ registerAbort }: KeyRequest) => new Promise(() => { registerAbort(stop); }));
  await open();
  fireEvent.click(screen.getByRole('radio', { name: /單一顏色/ }));
  await act(async () => { fireEvent.click(build()); });
  await vi.waitFor(() => expect(keyVideo).toHaveBeenCalled());
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(stop).toHaveBeenCalled();
  expect(status()).toBe('已取消');
});
