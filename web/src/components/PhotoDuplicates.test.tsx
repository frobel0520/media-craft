// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { UnreadableImageError } from '../lib/decode-image';
import { lookAt, SIDE } from '../lib/photo-match';
import { ContinueWith } from './ContinueButton';
import PhotoDuplicates from './PhotoDuplicates';
import { CurrentEntry, entryFor } from './ToolPane';
import { FEATURES } from '../lib/features';

const saved: File[] = [];
const handed: File[] = [];
const copied: string[] = [];
const zipped: string[] = [];
let hold: Promise<void> | null = null;
vi.mock('../lib/save-file', () => ({ saveFile: (file: File) => saved.push(file) }));
vi.mock('../lib/wasm-url', () => ({ currentWasmUrl: () => 'test.wasm' }));
vi.mock('../lib/wasm-client', () => ({ MediaWasmEngine: { load: async () => ({ inspectImage: () => ({ dateTime: null }) }) } }));
vi.mock('../lib/file-moment', () => ({ readMoment: async () => ({ date: new Date(2026, 0, 1), from: 'file' }) }));
vi.mock('../lib/zip-blob', () => ({
  ZIP_MAX_BYTES: 0xffffffff,
  zipBlobs: async (files: Array<{ name: string }>) => {
    zipped.push(...files.map(({ name }) => name));
    return new Blob(['zip']);
  },
}));
// 檔案內容是「場景 移動幾格 寬度 清晰度」。
vi.mock('../lib/photo-look', () => ({
  seePhoto: async (file: File) => {
    await hold;
    const text = await file.text();
    if (text === '壞掉') throw new UnreadableImageError('讀不到');
    const [scene, move, width, sharp] = text.split(' ').map(Number) as [number, number, number, number];
    const pixels = new Float32Array(SIDE * SIDE * 4);
    for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) {
      const wave = Math.sin(Math.floor((x + move + 40) / 11) * 12.9898 + Math.floor(y / 11) * 78.233 + scene * 37.719) * 43758.5453;
      pixels.fill((wave - Math.floor(wave)) * 255, (y * SIDE + x) * 4, (y * SIDE + x) * 4 + 3);
    }
    return { look: lookAt(pixels, width, width / 2), sharp, thumbnail: new Blob(['jpg']) };
  },
}));

beforeEach(() => {
  saved.length = handed.length = copied.length = zipped.length = 0;
  hold = null;
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText: async (text: string) => { copied.push(text); } } }));
  URL.createObjectURL = () => 'blob:x';
  URL.revokeObjectURL = () => {};
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.open = false; };
  render(
    <ContinueWith value={(...files) => { handed.push(...files); }}>
      <CurrentEntry value={entryFor(FEATURES.find(({ title }) => title === '找出重複的照片')!)}><PhotoDuplicates /></CurrentEntry>
    </ContinueWith>,
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const add = (...files: Array<[name: string, content: string]>) => (
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: files.map(([name, content]) => new File([content], name, { type: 'image/jpeg' })) } }));
const kept = () => screen.queryAllByRole('button', { name: /^留下 / }).filter((button) => button.getAttribute('aria-pressed') === 'true').map((button) => button.getAttribute('aria-label')!.slice(3));
const status = () => document.querySelector('.action-bar__status')!.textContent;
const ALBUM: Array<[string, string]> = [
  ['大.jpg', '1 0 4000 20'], ['小.jpg', '1 0 1000 20'], ['清楚.jpg', '2 0 4000 20'], ['糊掉.jpg', '2 5 4000 10'], ['沒有重複.jpg', '3 0 4000 20'],
];

it('keeps the best copy, lets every photo be changed, and hands over only the kept ones', async () => {
  add(...ALBUM);
  await screen.findByText('找到 2 組，共 4 張');
  expect(kept()).toEqual(['大.jpg', '清楚.jpg', '糊掉.jpg']);
  expect(status()).toMatch(/^留下 4 張，不留 1 張/);
  expect([screen.getByText('畫質最好'), screen.getByText('最清楚'), screen.getByText('比較糊')]).toHaveLength(3);

  fireEvent.click(screen.getByRole('checkbox', { name: /每組只留最清楚的一張/ }));
  expect(kept()).toEqual(['大.jpg', '清楚.jpg']);
  fireEvent.click(screen.getByRole('button', { name: '留下 小.jpg' }));
  fireEvent.click(screen.getByRole('button', { name: '留下 大.jpg' }));
  expect(kept()).toEqual(['小.jpg', '清楚.jpg']);

  fireEvent.click(screen.getByRole('button', { name: '複製不留的檔名' }));
  await screen.findByText('已複製 2 個檔名');
  expect(copied).toEqual(['大.jpg\n糊掉.jpg']);
  fireEvent.click(screen.getByRole('button', { name: '接著處理' }));
  expect(handed.map(({ name }) => name)).toEqual(['小.jpg', '清楚.jpg', '沒有重複.jpg']);
  fireEvent.click(screen.getByRole('button', { name: '下載留下的照片' }));
  await waitFor(() => expect(saved.map(({ name }) => name)).toEqual(['photos.zip']));
  expect(zipped).toEqual(['小.jpg', '清楚.jpg', '沒有重複.jpg']);
});

it('compares photos added later with the ones already there', async () => {
  add(['a.jpg', '1 0 4000 20']);
  await screen.findByText('沒有重複或很像的照片');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '下載留下的照片' }).disabled).toBe(true);
  add(['b.jpg', '1 0 800 20']);
  await screen.findByText('找到 1 組，共 2 張');
  expect(kept()).toEqual(['a.jpg']);
  fireEvent.click(screen.getByRole('button', { name: '清空' }));
  expect(screen.queryByText(/找到/)).toBeNull();
});

it('goes through a group in the large view', async () => {
  add(...ALBUM);
  await screen.findByText('找到 2 組，共 4 張');
  fireEvent.click(screen.getAllByRole('button', { name: '放大比較' })[1]!);
  screen.getByText('放大比較 1／2');
  fireEvent.click(screen.getByRole('button', { name: '下一張' }));
  screen.getByText('放大比較 2／2');
  fireEvent.click(screen.getByRole('checkbox', { name: '留下這張' }));
  expect(kept()).toEqual(['大.jpg', '清楚.jpg']);
  fireEvent.click(screen.getByRole('button', { name: '關閉放大比較' }));
  expect(screen.queryByText(/放大比較 /)).toBeNull();
});

it('names the photos it cannot read and still compares the rest', async () => {
  add(['壞.jpg', '壞掉'], ['a.jpg', '1 0 4000 20'], ['b.jpg', '1 0 800 20']);
  await screen.findByText('「壞.jpg」讀不到內容，沒有比對。');
  screen.getByText('找到 1 組，共 2 張');
});

it('adds nothing when cancelled', async () => {
  let release = () => {};
  hold = new Promise((resolve) => { release = resolve; });
  add(...ALBUM);
  fireEvent.click(await screen.findByRole('button', { name: '取消' }));
  release();
  await waitFor(() => expect(screen.queryByRole('button', { name: '取消' })).toBeNull());
  expect(screen.queryByText(/找到/)).toBeNull();
});
