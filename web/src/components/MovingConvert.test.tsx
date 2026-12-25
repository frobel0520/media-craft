// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FEATURES } from '../lib/features';
import type { MovingInfo } from '../lib/moving-image';
import type { ConvertRequest, MovingResponse } from '../workers/moving.worker';
import MovingConvert from './MovingConvert';
import { ToolPane } from './ToolPane';

let jobs: Array<{ request: ConvertRequest; reply: (data: MovingResponse) => void; terminated: boolean }> = [];

class FakeWorker {
  onmessage: ((event: { data: MovingResponse }) => void) | null = null;
  readonly job = { request: null as unknown as ConvertRequest, reply: (data: MovingResponse) => this.onmessage?.({ data }), terminated: false };
  postMessage(request: ConvertRequest): void {
    this.job.request = request;
    jobs.push(this.job);
    if (request.settings) return;
    const name = new TextDecoder().decode(request.buffer);
    void Promise.resolve().then(() => this.job.reply({ info: { ...INFO, kind: name.startsWith('webp') ? 'webp' : 'gif', transparent: name.endsWith('soft') } }));
  }
  terminate(): void {
    this.job.terminated = true;
  }
}
const INFO: MovingInfo = { kind: 'gif', width: 480, height: 270, frames: 48, durationMs: 6240, plays: 0, transparent: false };

beforeEach(() => {
  jobs = [];
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() { return {}; }
    async convertToBlob() { return new Blob(['x'], { type: 'image/webp' }); }
  });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:picture', revokeObjectURL: () => undefined }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(slug: string) {
  render(<ToolPane active entry={{ feature: FEATURES.find((feature) => feature.slug === slug) }}><MovingConvert wasmReady wasmUrl="https://example.com/core.wasm" /></ToolPane>);
}
async function add(...names: string[]) {
  const files = names.map((name) => new File([name.replace(/^.*\.(\w+)$/, '$1') + (name.includes('soft') ? 'soft' : '')], name));
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } });
  await waitFor(() => expect(document.querySelectorAll('.task-card')).toHaveLength(names.length));
}
const start = () => fireEvent.click(screen.getByRole('button', { name: /^開始處理/ }));
const work = () => jobs.filter(({ request }) => request.settings);
const card = (name: string) => within(screen.getByText(name).closest('.task-card')!);

it('turns GIFs into WebP and leaves out files that already are', async () => {
  open('gif-to-webp');
  await add('a.gif', 'b.webp');
  expect(card('a.gif').getByText(/^GIF · 480 × 270 · 48 張影格 · 6\.2 秒/)).toBeTruthy();
  expect(card('b.webp').getByText('已經是 WebP，不必轉換。只要改重播次數，請選「格式不變」')).toBeTruthy();
  start();
  await waitFor(() => expect(work()).toHaveLength(1));
  expect(work()[0]!.request.settings).toEqual({ target: 'webp', quality: 'exact', plays: null, background: null });
  await act(async () => work()[0]!.reply({ info: { ...INFO, kind: 'webp' }, buffer: new ArrayBuffer(3) }));
  await waitFor(() => expect(screen.getByRole('button', { name: '下載 a.webp' })).toBeTruthy());
});

it('asks about see-through areas only for a GIF made from a picture that has them', async () => {
  open('webp-to-gif');
  await add('plain.webp');
  expect(screen.queryByLabelText('畫質')).toBeNull();
  expect(screen.queryByRole('combobox', { name: /透明的地方/ })).toBeNull();
  await add('plain.webp', 'soft.webp').catch(() => undefined);
  await waitFor(() => expect(screen.getByRole('combobox', { name: /透明的地方/ })).toBeTruthy());
  fireEvent.change(screen.getByRole('combobox', { name: /透明的地方/ }), { target: { value: 'fill' } });
  fireEvent.change(screen.getByRole('combobox', { name: '重播' }), { target: { value: 'once' } });
  start();
  await waitFor(() => expect(work()).toHaveLength(1));
  expect(work()[0]!.request.settings).toEqual({ target: 'gif', quality: 'exact', plays: 1, background: '#ffffff' });
});

it('stops the work when it is cancelled', async () => {
  open('gif-to-apng');
  await add('a.gif');
  start();
  await waitFor(() => expect(work()).toHaveLength(1));
  expect(work()[0]!.request.settings).toMatchObject({ target: 'png' });
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  await waitFor(() => expect(work()[0]!.terminated).toBe(true));
});

it('explains that only exact WebP is possible when the browser cannot write WebP', async () => {
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() { return {}; }
    async convertToBlob() { return new Blob(['x'], { type: 'image/png' }); }
  });
  open('gif-to-webp');
  await add('a.gif');
  expect(screen.getByRole<HTMLOptionElement>('option', { name: /檔案較小/ }).disabled).toBe(true);
  expect(screen.getByText('這個瀏覽器只能存成無損的 WebP')).toBeTruthy();
});

it('changes only how often a picture plays and leaves its format alone', async () => {
  open('gif-repeat');
  await add('a.gif', 'b.webp');
  expect(screen.getByRole('radio', { name: /^格式不變/ }).getAttribute('aria-checked')).toBe('true');
  // 兩張都一直重播，所以先選只播一次。
  const repeat = screen.getByRole<HTMLSelectElement>('combobox', { name: '重播' });
  expect(repeat.value).toBe('once');
  expect([...repeat.options].map(({ text }) => text)).toEqual(['一直重播', '只播一次', '自己填次數']);
  fireEvent.change(repeat, { target: { value: 'forever' } });
  expect(screen.getAllByText('原本就一直重播，不必修改')).toHaveLength(2);
  fireEvent.change(repeat, { target: { value: 'times' } });
  fireEvent.change(screen.getByLabelText('總共播幾次'), { target: { value: '5' } });
  expect(screen.queryByText(/不必修改/)).toBeNull();
  expect(screen.getByRole('button', { name: '開始處理（2 張）' })).toBeTruthy();
});
