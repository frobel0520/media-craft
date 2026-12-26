// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { VectorRequest, VectorResponse } from '../workers/vector.worker';
import VectorWorkbench from './VectorWorkbench';

const saved: File[] = [];
vi.mock('../lib/save-file', () => ({ saveFile: (file: File) => saved.push(file) }));
vi.mock('../lib/wasm-url', () => ({ currentWasmUrl: () => 'test.wasm' }));

const workers: FakeWorker[] = [];
class FakeWorker {
  onmessage: ((event: { data: VectorResponse }) => void) | null = null;
  onerror: (() => void) | null = null;
  asked: VectorRequest[] = [];
  closed = false;
  constructor() { workers.push(this); }
  postMessage(request: VectorRequest) { this.asked.push(request); }
  terminate() { this.closed = true; }
}
const latest = () => workers.at(-1)!;
const answer = (data: VectorResponse) => act(() => latest().onmessage!({ data }));
const traced = () => latest().asked.flatMap((request) => ('trace' in request ? [request.trace] : []));
const vector = (...colors: string[]) => ({ vector: { svg: '<svg/>', colors, shapes: colors.length, points: 4 } });

beforeEach(() => {
  saved.length = workers.length = 0;
  vi.stubGlobal('Worker', FakeWorker);
  let next = 0;
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${++next}`, revokeObjectURL: () => undefined }));
  render(<VectorWorkbench />);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const add = (name: string) => fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], name, { type: 'image/png' })] } });
const pick = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const download = () => screen.getByRole('button', { name: '下載 SVG' }) as HTMLButtonElement;

it('traces right away with settings that fit the picture, then saves it under the same name', () => {
  expect(screen.queryByLabelText('圖片類型')).toBeNull();
  add('我的商標.png');
  answer({ opened: { width: 100, height: 80, kind: 'logo' } });
  expect((screen.getByLabelText('圖片類型') as HTMLSelectElement).value).toBe('logo');
  expect(traced()).toEqual([expect.objectContaining({ photo: false, colors: 16, backdrop: 'keep' })]);
  expect(download().disabled).toBe(true);
  answer(vector('#FFFFFF', '#E53935'));
  expect(screen.getByText(/^2 種顏色 · /)).toBeTruthy();
  fireEvent.click(download());
  expect(saved.map(({ name, type }) => [name, type])).toEqual([['我的商標.svg', 'image/svg+xml']]);
});

it('says what happens to a photo', () => {
  add('cat.png');
  answer({ opened: { width: 100, height: 80, kind: 'photo' } });
  expect((screen.getByLabelText('圖片類型') as HTMLSelectElement).value).toBe('photo');
  expect(screen.getByText(/一塊一塊的顏色/)).toBeTruthy();
  expect(traced()).toEqual([expect.objectContaining({ photo: true, colors: 30 })]);
});

it('only traces the last change made while it was busy', () => {
  add('a.png');
  answer({ opened: { width: 100, height: 80, kind: 'logo' } });
  pick('顏色數量', '8');
  pick('顏色數量', '4');
  pick('底色', 'outside');
  expect(traced()).toHaveLength(1);
  answer(vector('#FFFFFF'));
  expect(traced()).toHaveLength(2);
  expect(traced()[1]).toMatchObject({ colors: 4, backdrop: 'outside' });
  expect(download().disabled).toBe(true);
  answer(vector('#FFFFFF', '#000000', '#E53935'));
  expect(screen.getByText(/^3 種顏色 · /)).toBeTruthy();
});

it('remembers the settings of each kind', () => {
  add('a.png');
  answer({ opened: { width: 100, height: 80, kind: 'logo' } });
  answer(vector('#FFFFFF'));
  pick('顏色數量', '4');
  answer(vector('#FFFFFF'));
  pick('圖片類型', 'mono');
  answer(vector('#000000'));
  expect(traced().at(-1)).toMatchObject({ colors: null, threshold: null });
  expect(screen.queryByLabelText('顏色數量')).toBeNull();
  fireEvent.click(screen.getByLabelText('自動分出黑與白'));
  expect(traced().at(-1)).toMatchObject({ threshold: 128 });
  answer(vector('#000000'));
  fireEvent.click(screen.getByLabelText('白色變成透明'));
  expect(traced().at(-1)).toMatchObject({ threshold: 128, backdrop: 'all' });
  answer(vector('#000000'));
  pick('圖片類型', 'logo');
  expect(traced().at(-1)).toMatchObject({ colors: 4, backdrop: 'keep' });
});

it('explains when nothing is left', () => {
  add('red.png');
  answer({ opened: { width: 10, height: 10, kind: 'logo' } });
  answer(vector('#E53935'));
  pick('底色', 'all');
  answer(vector());
  expect(screen.getByRole('alert').textContent).toContain('什麼都不剩');
  expect(download().disabled).toBe(true);
  pick('底色', 'keep');
  answer(vector('#E53935'));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(download().disabled).toBe(false);
});

it('does not offer the previous result when the new settings fail', () => {
  add('a.png');
  answer({ opened: { width: 100, height: 80, kind: 'logo' } });
  answer(vector('#FFFFFF'));
  expect(download().disabled).toBe(false);
  fireEvent.change(screen.getByLabelText(/^細節/), { target: { value: '100' } });
  answer({ error: '這張圖片太零碎' });
  expect(screen.getByRole('alert').textContent).toContain('太零碎');
  expect(download().disabled).toBe(true);
  expect(screen.queryByAltText('轉成 SVG 的圖片')).toBeNull();
});

it('asks to start over when the worker breaks down', () => {
  add('a.png');
  answer({ opened: { width: 100, height: 80, kind: 'logo' } });
  act(() => latest().onerror!());
  expect(screen.getByRole('alert').textContent).toContain('記憶體不足');
  expect(screen.queryByLabelText('圖片類型')).toBeNull();
  expect(screen.queryByText('正在描圖…')).toBeNull();
});

it('starts over with another picture, and says so when one cannot be read', () => {
  add('a.png');
  answer({ opened: { width: 100, height: 80, kind: 'logo' } });
  add('broken.png');
  expect(workers[0]!.closed).toBe(true);
  expect(screen.queryByLabelText('圖片類型')).toBeNull();
  answer({ error: '無法讀取這張圖片' });
  expect(screen.getByRole('alert').textContent).toContain('無法讀取這張圖片');
  expect(screen.queryByRole('button', { name: '下載 SVG' })).toBeNull();
});

it('zooms in on the edges and moves with the arrow keys', () => {
  add('a.png');
  answer({ opened: { width: 100, height: 80, kind: 'logo' } });
  answer(vector('#FFFFFF'));
  const left = () => (screen.getByAltText('轉成 SVG 的圖片') as HTMLElement).style.left;
  expect(left()).toBe('');
  fireEvent.click(screen.getByRole('button', { name: '放大 4 倍' }));
  expect(left()).toBe('-150%');
  fireEvent.keyDown(screen.getByRole('application'), { key: 'ArrowLeft' });
  expect(left()).toBe('-100%');
  fireEvent.click(screen.getByRole('button', { name: '看整張' }));
  expect(left()).toBe('');
});
