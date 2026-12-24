// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GifVideoRequest } from '../lib/gif-video';
import type { GifWorkerRequest, GifWorkerResponse } from '../workers/gif.worker';
import GifEditWorkbench from './GifEditWorkbench';

const mocks = vi.hoisted(() => ({ toVideo: vi.fn(), info: { width: 400, height: 300, frames: 12, durationMs: 1200, transparent: false } }));
vi.mock('../lib/gif-video', () => ({ gifToVideo: mocks.toVideo }));
vi.mock('../lib/video-compress', async (original) => ({ ...await original<object>(), detectFastFormats: async () => new Set(['mp4-h264']) }));

let workers: FakeWorker[] = [];
class FakeWorker {
  onmessage: ((event: MessageEvent<GifWorkerResponse>) => void) | null = null;
  request!: GifWorkerRequest;
  terminated = false;
  constructor() {
    workers.push(this);
  }
  postMessage(request: GifWorkerRequest): void {
    this.request = request;
    if (request.type === 'inspect') queueMicrotask(() => this.reply({ type: 'inspected', info: mocks.info }));
  }
  reply(data: GifWorkerResponse): void {
    this.onmessage?.(new MessageEvent('message', { data }));
  }
  terminate(): void {
    this.terminated = true;
  }
}

beforeEach(() => {
  workers = [];
  mocks.info.transparent = false;
  mocks.toVideo.mockReset().mockResolvedValue({ blob: new Blob([new Uint8Array(1024)]), width: 400, height: 300, durationMs: 2400 });
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openGif() {
  render(<GifEditWorkbench wasmReady wasmUrl="https://example.com/core.wasm" />);
  const file = Object.assign(new File([new Uint8Array(5000)], 'cat.gif', { type: 'image/gif' }), { arrayBuffer: async () => new ArrayBuffer(5000) });
  await act(async () => void fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } }));
  await screen.findAllByText('400 × 300 · 12 張影格 · 1.2 秒');
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const set = (name: RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const editing = () => workers.find(({ request }) => request?.type === 'edit');

it('crops, changes the speed and plays backwards in one go', async () => {
  await openGif();
  expect(button('產生 GIF').disabled).toBe(true);
  expect(screen.getByText('先選裁切、速度或播放順序')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: '1:1 正方形' }));
  expect(screen.getByText('裁切畫面：留下 300 × 300')).toBeTruthy();
  set(/^播放速度/, '2');
  set(/^播放順序/, 'backward');
  await act(async () => void fireEvent.click(button('產生 GIF')));
  await vi.waitFor(() => expect(editing()?.request).toMatchObject({ edit: { area: { x: 50, y: 0, width: 300, height: 300 }, speed: 2, order: 'backward' } }));
  await act(async () => editing()!.reply({ type: 'edited', buffer: new ArrayBuffer(2048), info: { width: 300, height: 300, frames: 12, durationMs: 600 } }));
  expect(screen.getByRole('link', { name: '下載 GIF' }).getAttribute('download')).toBe('cat-edited.gif');
  expect(screen.getByText('300 × 300 · 12 張影格 · 0.6 秒')).toBeTruthy();
  set(/^播放速度/, '3');
  expect(screen.queryByRole('link', { name: '下載 GIF' })).toBeNull();
});

it('turns the whole GIF into a video and asks for a colour only when it is see-through', async () => {
  mocks.info.transparent = true;
  await openGif();
  expect(screen.queryByLabelText('透明處的顏色')).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: /轉成影片/ }));
  set(/^透明處的顏色/, '#112233');
  set(/^重複播放/, '2');
  await act(async () => void fireEvent.click(button('轉成影片')));
  const request = mocks.toVideo.mock.calls[0]![0] as GifVideoRequest;
  expect(request).toMatchObject({ edit: { area: null, speed: 1, order: 'forward' }, formatId: 'mp4-h264', times: 2, background: '#112233' });
  expect((await screen.findByRole('link', { name: '下載 MP4' })).getAttribute('download')).toBe('cat.mp4');
  expect(screen.getByText('400 × 300 · 2.4 秒')).toBeTruthy();
});

it('stops when cancelled and explains a failure', async () => {
  await openGif();
  fireEvent.click(screen.getByRole('radio', { name: /轉成影片/ }));
  let signal!: AbortSignal;
  mocks.toVideo.mockImplementationOnce((_request, given: AbortSignal) => {
    signal = given;
    return new Promise(() => undefined);
  });
  await act(async () => void fireEvent.click(button('轉成影片')));
  await vi.waitFor(() => expect(signal).toBeTruthy());
  fireEvent.click(button('取消'));
  expect(signal.aborted).toBe(true);
  mocks.toVideo.mockRejectedValueOnce(new Error('EncodingError'));
  await act(async () => void fireEvent.click(button('轉成影片')));
  expect((await screen.findByRole('alert')).textContent).toContain('無法轉成影片');
});
