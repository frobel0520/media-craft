// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { GifWorkerRequest, GifWorkerResponse } from '../workers/gif.worker';
import { GifMaker } from './GifMaker';

const info = { width: 640, height: 480, frames: 2, durationMs: 3000 };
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
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:gif', revokeObjectURL: () => undefined }));
  render(<GifMaker wasmReady wasmUrl="https://example.com/core.wasm" />);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function add(...names: string[]) {
  const files = names.map((name) => new File(['x'], name, { type: name.endsWith('.gif') ? 'image/gif' : 'image/png' }));
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } });
}
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const order = () => [...document.querySelectorAll('.pdf-page__name')].map(({ textContent }) => textContent);
const latest = () => workers.at(-1)!;
function built() {
  const { request } = latest();
  if (request.type !== 'build') throw new Error(request.type);
  return request;
}

it('needs two pictures and sends them in the chosen order with their own times', () => {
  add('10.png');
  expect(button('產生 GIF').disabled).toBe(true);
  add('9.png');
  expect(order()).toEqual(['10.png', '9.png']);
  fireEvent.click(button('依檔名排序'));
  expect(order()).toEqual(['9.png', '10.png']);
  fireEvent.click(button('把第 1 張往後移'));
  fireEvent.change(screen.getByLabelText('每張停留（秒）'), { target: { value: '0.5' } });
  fireEvent.change(screen.getByLabelText(/第 2 張停留秒數/), { target: { value: '2.5' } });
  fireEvent.click(screen.getByLabelText('保持透明'));
  fireEvent.click(button('產生 GIF'));
  const { frames, options } = built();
  expect(frames.map(({ file, ...rest }) => [file.name, rest])).toEqual([['10.png', { seconds: 0.5 }], ['9.png', { seconds: 2.5 }]]);
  expect(options).toEqual({ side: 640, fit: 'contain', background: null, dither: true, repeat: true });
});

it('offers the GIF until something changes', async () => {
  add('a.png', 'b.png');
  fireEvent.click(button('產生 GIF'));
  latest().reply({ type: 'progress', count: 1 });
  expect(await screen.findByText('正在處理 1／2 張…')).toBeTruthy();
  latest().reply({ type: 'built', buffer: new ArrayBuffer(2048), info });
  const link = await screen.findByRole('link', { name: '下載 GIF' });
  expect(link.getAttribute('download')).toBe('a-animation.gif');
  expect(screen.getByText(/640 × 480 · 2 張 · 3.0 秒/)).toBeTruthy();
  fireEvent.click(button('移除第 1 張'));
  expect(screen.queryByRole('link', { name: '下載 GIF' })).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('已移除第 1 張');
});

it('joins GIFs and pictures, keeping the size and times of the GIF', async () => {
  add('a.gif', 'end.png');
  expect(screen.getByText('正在讀取 GIF…')).toBeTruthy();
  await vi.waitFor(() => expect(workers).toHaveLength(1));
  expect(latest().request.type).toBe('inspect');
  const gif = { kind: 'gif', plays: 0, transparent: false, width: 800, height: 600, frames: 12, durationMs: 1200 } as const;
  latest().reply({ type: 'inspected', info: gif });
  expect(await screen.findByText('12 格 · 1.2 秒')).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>('每張圖片停留（秒）').value).toBe('1');
  expect(screen.getByLabelText<HTMLInputElement>(/最長邊/).value).toBe('800');
  fireEvent.click(button('產生 GIF'));
  expect(built().options.side).toBe(800);
  expect(built().frames.map(({ file, ...rest }) => [file.name, rest])).toEqual([['a.gif', { gif }], ['end.png', { seconds: 1 }]]);
  latest().reply({ type: 'progress', count: 6 });
  expect(await screen.findByText('正在處理 6／13 格…')).toBeTruthy();
});

it('names the GIF that cannot be read and adds nothing', async () => {
  add('ok.png');
  add('b.png', 'broken.gif');
  await vi.waitFor(() => expect(workers).toHaveLength(1));
  latest().reply({ type: 'error', message: 'GIF 格式不正確，或畫面超過 1,000 萬像素' });
  expect((await screen.findByRole('alert')).textContent).toBe('broken.gif：GIF 格式不正確，或畫面超過 1,000 萬像素');
  expect(order()).toEqual(['ok.png']);
  expect(button('產生 GIF')).toBeTruthy();
});

it('stops when cancelled and shows why a picture failed', async () => {
  add('a.png', 'b.png');
  fireEvent.click(button('產生 GIF'));
  fireEvent.click(button('取消'));
  expect(latest().terminated).toBe(true);
  expect(button('產生 GIF').disabled).toBe(false);
  fireEvent.click(button('產生 GIF'));
  latest().reply({ type: 'error', message: 'b.png：無法讀取這張圖片' });
  expect((await screen.findByRole('alert')).textContent).toBe('b.png：無法讀取這張圖片');
});

it('fixes times outside the allowed range when leaving the field', () => {
  add('a.png', 'b.png');
  const field = screen.getByLabelText<HTMLInputElement>('每張停留（秒）');
  fireEvent.change(field, { target: { value: '90' } });
  expect(field.getAttribute('aria-invalid')).toBe('true');
  fireEvent.blur(field);
  expect([field.value, field.getAttribute('aria-invalid')]).toEqual(['60', 'false']);
});

it('refuses more than 100 pictures and keeps the ones already added', () => {
  add('a.png');
  add(...Array.from({ length: 100 }, (_, at) => `${at}.png`));
  expect(screen.getByRole('alert').textContent).toMatch(/最多 100 張/);
  expect(order()).toEqual(['a.png']);
});
