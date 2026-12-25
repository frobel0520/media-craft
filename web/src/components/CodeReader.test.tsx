// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FoundCode } from '../lib/code-read';
import type { CodeRequest, CodeResponse } from '../workers/code.worker';
import CodeReader from './CodeReader';

const saved: File[] = [];
const copied: string[] = [];
vi.mock('../lib/save-file', () => ({ saveFile: (file: File) => saved.push(file) }));
vi.mock('../lib/wasm-url', () => ({ currentWasmUrl: () => 'test.wasm' }));

const workers: FakeWorker[] = [];
class FakeWorker {
  onmessage: ((event: { data: CodeResponse }) => void) | null = null;
  onerror: (() => void) | null = null;
  asked: string[] = [];
  closed = false;
  constructor() { workers.push(this); }
  postMessage({ file }: CodeRequest) { this.asked.push(file.name); }
  terminate() { this.closed = true; }
}
const latest = () => workers.at(-1)!;
const answer = (data: CodeResponse) => act(() => latest().onmessage!({ data }));
const code = (text: string, kind: FoundCode['kind'] = 'qr'): FoundCode => ({ kind, text, corners: [{ x: 0, y: 0 }, { x: 0.5, y: 0 }, { x: 0.5, y: 0.5 }, { x: 0, y: 0.5 }] });

beforeEach(() => {
  saved.length = copied.length = workers.length = 0;
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:photo', revokeObjectURL: () => undefined }));
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText: async (text: string) => { copied.push(text); } } }));
  render(<CodeReader />);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const add = (...names: string[]) => fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: names.map((name) => new File(['x'], name, { type: 'image/png' })) } });
const click = async (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

it('offers what is worth copying, and only once when there is one code', async () => {
  add('wifi.png');
  expect(screen.getByText('讀取中 1／1')).toBeTruthy();
  answer({ codes: [code('WIFI:T:WPA;S:home;P:secret;;')], done: true });
  await click('複製密碼');
  expect(copied).toEqual(['secret']);
  expect(screen.getByText('已複製密碼')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '下載 CSV' })).toBeNull();
});

it('shows what it has while still looking', async () => {
  add('a.png');
  answer({ codes: [code('first')], done: false });
  expect(screen.getByText('還在找其他的…')).toBeTruthy();
  await click('複製內容');
  answer({ codes: [code('first'), code('second')], done: true });
  expect(screen.queryByText('還在找其他的…')).toBeNull();
  expect(within(screen.getByRole('region', { name: '第 2 個：文字' })).getByText('second')).toBeTruthy();
  await click('全部複製');
  expect(copied).toEqual(['first', 'first\nsecond']);
});

it('reads several pictures in turn, and saves a table', async () => {
  add('a.png', 'b.png', 'c.png');
  answer({ codes: [code('https://example.com/')], done: true });
  answer({ codes: [], done: true });
  answer({ error: '無法讀取這張圖片' });
  expect(latest().asked).toEqual(['a.png', 'b.png', 'c.png']);
  expect(screen.getByText(/^這張沒有找到/)).toBeTruthy();
  expect(screen.getByText('無法讀取這張圖片')).toBeTruthy();
  const link = screen.getByRole('link', { name: '開啟 example.com' });
  expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]).toEqual(['https://example.com/', '_blank', 'noopener noreferrer nofollow']);
  add('d.png');
  answer({ codes: [code('=1+1', 'code128')], done: true });
  await click('下載 CSV');
  expect(await saved[0]!.text()).toContain('"d.png","Code 128 條碼","一維條碼","\'=1+1"');
});

it('stops reading a picture that was removed, and starts over after a crash', () => {
  add('big.png', 'next.png');
  fireEvent.click(screen.getByRole('button', { name: '移除 big.png' }));
  expect(workers[0]!.closed).toBe(true);
  expect(latest().asked).toEqual(['next.png']);
  act(() => latest().onerror!());
  expect(screen.getByText('記憶體不足，請重新整理頁面後再試')).toBeTruthy();
  add('again.png');
  expect(workers).toHaveLength(3);
  answer({ codes: [], done: true });
  expect(screen.getByText('沒有找到 QR Code 或條碼')).toBeTruthy();
});
