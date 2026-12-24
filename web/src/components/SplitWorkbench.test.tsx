// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Box } from '../lib/crop-box';
import SplitWorkbench from './SplitWorkbench';

const mocks = vi.hoisted(() => ({ open: vi.fn(), split: vi.fn() }));
vi.mock('../lib/image-split-render', () => ({ openSplitSource: mocks.open, splitImage: mocks.split }));

const buildZip = vi.fn(async (_files: Array<{ name: string; buffer: ArrayBuffer }>) => new ArrayBuffer(8));
let saved: string[] = [];
const revoked: string[] = [];

beforeEach(() => {
  saved = [];
  revoked.length = 0;
  let urls = 0;
  buildZip.mockClear();
  mocks.open.mockReset().mockImplementation(async (file: File) => ({ file, type: 'image/jpeg', width: 1200, height: 900, edges: Array(900).fill(0) }));
  mocks.split.mockReset().mockImplementation(async function* (_source: unknown, parts: Box[]) {
    for (const _part of parts) yield Object.assign(new Blob([new Uint8Array(1024)], { type: 'image/jpeg' }), { arrayBuffer: async () => new ArrayBuffer(1024) });
  });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${urls++}`, revokeObjectURL: (url: string) => revoked.push(url) }));
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download); });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openPhoto(name = 'trip.jpg') {
  render(<SplitWorkbench wasmReady buildZip={buildZip} />);
  await act(async () => void fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], name, { type: 'image/jpeg' })] } }));
}
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const set = (name: RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const asked = () => mocks.split.mock.lastCall![1] as Box[];

it('cuts a square 3 × 3 from the middle and packs the tiles', async () => {
  await openPhoto();
  expect(screen.getByText('切成 9 張，每張 300 × 300')).toBeTruthy();
  await act(async () => void fireEvent.click(button('切成 9 張')));
  expect(asked()[0]).toEqual({ x: 150, y: 0, width: 300, height: 300 });
  expect(asked()[8]).toEqual({ x: 750, y: 600, width: 300, height: 300 });
  expect(screen.getByText(/從第 9 張開始/)).toBeTruthy();
  fireEvent.click(button('下載第 2 張'));
  await act(async () => void fireEvent.click(button('下載全部（ZIP）')));
  expect(saved).toEqual(['trip-2.jpg', 'trip-split.zip']);
  expect(buildZip.mock.lastCall![0].map(({ name }) => name)).toEqual(Array.from({ length: 9 }, (_, index) => `trip-${index + 1}.jpg`));
  set(/^橫向幾張/, '4');
  expect(screen.queryByRole('button', { name: '下載全部（ZIP）' })).toBeNull();
  expect(revoked.length).toBeGreaterThanOrEqual(9);
});

it('splits the whole picture and refuses a single tile', async () => {
  await openPhoto();
  set(/^每張的形狀/, '0');
  set(/^直向幾張/, '1');
  expect(screen.queryByRole('group', { name: /要留下的範圍/ })).toBeNull();
  expect(screen.getByText('切成 3 張，每張 400 × 900')).toBeTruthy();
  set(/^橫向幾張/, '1');
  expect(screen.getByText('請選兩張以上')).toBeTruthy();
  expect(button(/^切成/).disabled).toBe(true);
});

it('cuts a long picture by count or by height', async () => {
  mocks.open.mockImplementation(async (file: File) => ({ file, type: 'image/png', width: 500, height: 4000, edges: Array(4000).fill(0) }));
  await openPhoto('chat.png');
  fireEvent.click(screen.getByRole('radio', { name: /長圖切段/ }));
  expect(screen.getByLabelText<HTMLInputElement>('切成幾張').value).toBe('5');
  set(/^切成幾張/, '4');
  await act(async () => void fireEvent.click(button('切成 4 張')));
  expect(asked().map(({ y }) => y)).toEqual([0, 1000, 2000, 3000]);
  set(/^怎麼分/, 'height');
  set(/^每張最高/, '1500');
  expect(button('切成 3 張').disabled).toBe(false);
  set(/^每張最高/, '4000');
  expect(screen.getByText('圖片沒有超過這個高度，不必切開')).toBeTruthy();
});

it('stops when cancelled and says why a picture cannot be opened', async () => {
  await openPhoto();
  let release!: () => void;
  mocks.split.mockImplementationOnce(async function* () {
    yield new Blob(['a'], { type: 'image/jpeg' });
    await new Promise<void>((resolve) => { release = resolve; });
    yield new Blob(['b'], { type: 'image/jpeg' });
  });
  await act(async () => void fireEvent.click(button('切成 9 張')));
  expect(screen.getByText('正在切第 2／9 張…')).toBeTruthy();
  fireEvent.click(button('取消'));
  await act(async () => release());
  expect(screen.queryByRole('list', { name: '切好的圖片' })).toBeNull();
  mocks.open.mockRejectedValueOnce(new Error('原圖最多 6,400 萬像素'));
  await act(async () => void fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'big.jpg', { type: 'image/jpeg' })] } }));
  expect(screen.getByRole('alert').textContent).toContain('6,400 萬像素');
});
