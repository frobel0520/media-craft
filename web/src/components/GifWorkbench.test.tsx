// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { GifWorkerRequest, GifWorkerResponse } from '../workers/gif.worker';
import { GifWorkbench } from './GifWorkbench';

const info = { kind: 'gif' as const, plays: 0, transparent: false, width: 400, height: 300, frames: 12, durationMs: 1200 };
let workers: FakeWorker[] = [];

class FakeWorker {
  onmessage: ((event: MessageEvent<GifWorkerResponse>) => void) | null = null;
  onerror: (() => void) | null = null;
  request!: GifWorkerRequest;
  terminated = false;
  constructor() {
    workers.push(this);
  }
  postMessage(request: GifWorkerRequest): void {
    this.request = request;
    if (request.type === 'inspect') queueMicrotask(() => this.reply({ type: 'inspected', info }));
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
  let count = 0;
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${++count}`, revokeObjectURL: () => undefined }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openGif(mode: string) {
  render(<GifWorkbench wasmReady wasmUrl="https://example.com/core.wasm" optimize={async () => new ArrayBuffer(4)} />);
  fireEvent.click(screen.getByRole('radio', { name: new RegExp(mode) }));
  const file = Object.assign(new File([new Uint8Array(5000)], 'cat.gif', { type: 'image/gif' }), {
    arrayBuffer: async () => new ArrayBuffer(5000),
  });
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } });
  await screen.findByText(/400 × 300 · 12 張影格 · 1.2 秒/);
}

const compressing = () => workers.find((worker) => worker.request.type !== 'inspect');

it('sends the target size and explains when it cannot be reached', async () => {
  await openGif('指定大小');
  fireEvent.change(screen.getByLabelText('檔案大小上限（MB）'), { target: { value: '0.5' } });
  fireEvent.change(screen.getByLabelText('影格'), { target: { value: '2' } });
  fireEvent.click(screen.getByRole('button', { name: '開始壓縮' }));
  await vi.waitFor(() => expect(compressing()?.request).toMatchObject({ type: 'target', targetBytes: 524_288, frameStep: 2 }));

  compressing()!.reply({ type: 'progress', count: 3 });
  await screen.findByText(/第 3 次嘗試/);
  compressing()!.reply({
    type: 'compressed',
    buffer: new ArrayBuffer(1000),
    info: { ...info, width: 32, height: 24 },
    settings: { maxWidth: 32, colors: 128, frameStep: 2, tolerance: 8 },
    reached: false,
  });
  expect((await screen.findByRole('alert')).textContent).toContain('無法壓到指定大小');
  expect(screen.getByText(/32 × 24/)).toBeTruthy();
  expect(screen.getByRole('button', { name: '下載 GIF' })).toBeTruthy();
});

it('cancels a running job and ignores its result', async () => {
  await openGif('自訂設定');
  fireEvent.click(screen.getByRole('button', { name: '開始壓縮' }));
  await vi.waitFor(() => expect(compressing()?.request).toMatchObject({ type: 'compress', settings: { maxWidth: 480, colors: 128 } }));
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(compressing()!.terminated).toBe(true);
  expect(screen.getByRole('button', { name: '開始壓縮' })).toBeTruthy();
  expect(screen.queryByAltText('壓縮後 GIF')).toBeNull();
});

it('rejects an empty target size', async () => {
  await openGif('指定大小');
  fireEvent.change(screen.getByLabelText('檔案大小上限（MB）'), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: '開始壓縮' }));
  expect((await screen.findByRole('alert')).textContent).toBe('請輸入大於 0 的目標大小');
});
