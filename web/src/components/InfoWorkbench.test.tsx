// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import InfoWorkbench from './InfoWorkbench';

const saved: File[] = [];
const copied: string[] = [];
vi.mock('../lib/save-file', () => ({ saveFile: (file: File) => saved.push(file) }));
vi.mock('../lib/wasm-url', () => ({ currentWasmUrl: () => 'test.wasm' }));
vi.mock('../lib/file-info-media', () => ({
  describeMedia: async (file: File) => {
    if (file.name.startsWith('broken')) throw new Error('unsupported');
    return { rows: [{ label: '長度', value: '0:05.0' }], privacy: '拍攝地點', cleanup: 'convert-video' };
  },
}));
vi.mock('../lib/wasm-client', () => ({
  MediaWasmEngine: {
    load: async () => ({
      inspectImage: (bytes: Uint8Array) => {
        const photo = new TextDecoder().decode(bytes).startsWith('photo');
        return {
          format: photo ? 'jpeg' : 'unknown', width: 400, height: 300, hasPrivacyRisk: true, tagsFound: ['EXIF', 'GPS'], dateTime: null,
          shot: { location: [25_033_964, 121_564_472] },
        };
      },
    }),
  },
}));

beforeEach(() => {
  saved.length = copied.length = 0;
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText: async (text: string) => { copied.push(text); } } }));
  render(<InfoWorkbench />);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const add = (...files: Array<[name: string, content: string]>) => fireEvent.change(document.querySelector('input[type=file]')!, {
  target: { files: files.map(([name, content]) => new File([content], name, { lastModified: 0 })) },
});
const card = (name: string) => screen.getByRole('heading', { name }).closest('li')!;

it('lists every file and says how to remove what gives you away', async () => {
  add(['a.jpg', 'photo'], ['b.mp4', 'video']);
  expect(await within(card('a.jpg')).findByText('25.033964, 121.564472')).toBeTruthy();
  expect(await within(card('b.mp4')).findByText('0:05.0')).toBeTruthy();
  expect(within(card('a.jpg')).getByRole('link', { name: '清除照片隱私資訊' }).getAttribute('href')).toBe('#image/lossless-strip');
  expect(within(card('b.mp4')).getByRole('link', { name: '影片工具' }).getAttribute('href')).toBe('#video/edit');
});

it('still shows the size of files it cannot read', async () => {
  add(['broken.mkv', 'xx']);
  expect(await screen.findByText('看不懂這種格式，只列出基本資訊')).toBeTruthy();
  expect(within(card('broken.mkv')).getByText('2 B')).toBeTruthy();
});

it('copies one or all, and saves a table that Excel opens in Chinese', async () => {
  add(['a.jpg', 'photo'], ['b.mp4', 'video']);
  await within(card('b.mp4')).findByText('0:05.0');
  fireEvent.click(screen.getByRole('button', { name: '複製 b.mp4 的資訊' }));
  await screen.findByText('已複製 b.mp4 的資訊');
  fireEvent.click(screen.getByRole('button', { name: '全部複製' }));
  await screen.findByText('已複製 2 個檔案的資訊');
  expect(copied[0]).toBe('b.mp4\n檔案大小：5 B\n長度：0:05.0');
  expect(copied[1]!.split('\n\n')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: '下載 CSV' }));
  const bytes = new Uint8Array(await saved[0]!.arrayBuffer());
  expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(new TextDecoder().decode(bytes).split('\r\n')[0]).toBe('"檔名","檔案大小","格式","尺寸","像素","dpi","300 dpi 印出來","拍攝地點","長度"');
});

it('drops a file from the list', async () => {
  add(['a.jpg', 'photo'], ['b.mp4', 'video']);
  fireEvent.click(screen.getByRole('button', { name: '移除 a.jpg' }));
  expect(screen.queryByRole('heading', { name: 'a.jpg' })).toBeNull();
  expect(await within(card('b.mp4')).findByText('0:05.0')).toBeTruthy();
});
