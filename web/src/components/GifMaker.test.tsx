// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { GifWorkerRequest, GifWorkerResponse } from '../workers/gif.worker';
import { GifMaker } from './GifMaker';

const info = { width: 640, height: 480, frames: 2, durationMs: 3000 };
let workers: FakeWorker[] = [];

class FakeWorker {
  onmessage: ((event: MessageEvent<GifWorkerResponse>) => void) | null = null;
  request!: Extract<GifWorkerRequest, { type: 'build' }>;
  terminated = false;
  constructor() {
    workers.push(this);
  }
  postMessage(request: Extract<GifWorkerRequest, { type: 'build' }>): void {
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
  const files = names.map((name) => new File(['x'], name, { type: 'image/png' }));
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } });
}
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const order = () => [...document.querySelectorAll('.pdf-page__name')].map(({ textContent }) => textContent);
const latest = () => workers.at(-1)!;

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
  const { frames, options } = latest().request;
  expect(frames.map(({ file, seconds }) => [file.name, seconds])).toEqual([['10.png', 0.5], ['9.png', 2.5]]);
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
  fireEvent.click(button('刪除第 1 張'));
  expect(screen.queryByRole('link', { name: '下載 GIF' })).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('已刪除第 1 張');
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
