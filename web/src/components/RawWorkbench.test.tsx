// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { rawFile, tiff } from '../lib/camera-raw.fixtures';
import { ContinueWith } from './ContinueButton';
import RawWorkbench from './RawWorkbench';
import { ToolPane } from './ToolPane';

const saved: File[] = [];
vi.mock('../lib/save-file', () => ({ saveFile: (file: File) => saved.push(file) }));

const next = vi.fn();
beforeEach(() => {
  saved.length = 0;
  next.mockClear();
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  render(<ContinueWith value={next}><ToolPane active><RawWorkbench /></ToolPane></ContinueWith>);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
async function add(...files: File[]) {
  await act(async () => { fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } }); });
  await waitFor(() => expect(screen.queryByText('取消')).toBeNull());
}
const read = async (file: File) => String.fromCharCode(...new Uint8Array(await file.arrayBuffer()));

it('takes out one photo, with or without what the camera wrote', async () => {
  expect(screen.queryByRole('checkbox')).toBeNull();
  await add(rawFile('IMG_1.CR3', [6000, 4000]));
  expect(screen.getByText('6,000 × 4,000 px')).toBeTruthy();
  expect(screen.queryByText('比 RAW 小')).toBeNull();
  fireEvent.click(button('下載 JPEG'));
  fireEvent.click(screen.getByRole('checkbox', { name: '保留拍攝時間、相機與曝光資訊' }));
  fireEvent.click(button('下載 JPEG'));
  expect(saved.map(({ name, type }) => [name, type])).toEqual([['IMG_1.jpg', 'image/jpeg'], ['IMG_1.jpg', 'image/jpeg']]);
  expect(await read(saved[0]!)).toContain('Example One');
  expect(await read(saved[1]!)).not.toContain('Example');
});

it('packs many photos, tells the ones apart that share a name, and says which are small', async () => {
  await add(rawFile('b.nef', [6000, 4000]), rawFile('a.cr2', [6000, 4000]), rawFile('a.nef', [1616, 1080]));
  expect(screen.getByText(/有 1 張照片比 RAW 小/)).toBeTruthy();
  expect(screen.getAllByText('比 RAW 小')).toHaveLength(1);
  await act(async () => { fireEvent.click(button('下載 3 張（ZIP）')); });
  await waitFor(() => expect(saved.map(({ name }) => name)).toEqual(['raw-photos.zip']));
  expect((await read(saved[0]!)).match(/PK\x01\x02[^]{42}[^.]+\.jpg/g)!.map((entry) => entry.slice(46))).toEqual(['a.jpg', 'a-2.jpg', 'b.jpg']);
  expect(screen.getByText('已下載 3 張照片')).toBeTruthy();

  fireEvent.click(button('下載 b.jpg'));
  fireEvent.click(button('移除 a.nef'));
  expect(screen.queryByText(/比 RAW 小/)).toBeNull();
  fireEvent.click(button('接著處理'));
  expect([saved[1]!.name, next.mock.lastCall!.map(({ name }: File) => name)]).toEqual(['b.jpg', ['a.jpg', 'b.jpg']]);
});

it('explains which files have no photo, also when nothing is left to show', async () => {
  const empty = new File([Uint8Array.from(tiff([]))], 'phone.dng');
  await add(empty);
  expect(screen.getByRole('alert').textContent).toMatch(/^phone\.dng：裡面找不到相機存好的照片/);
  expect(screen.queryByRole('checkbox')).toBeNull();
  await add(rawFile('a.nef', [1616, 1080]), empty);
  expect(screen.getByRole('alert').textContent).toContain('phone.dng');
  expect(screen.getByText(/這張照片比 RAW（大約 6,000 × 4,000）小/)).toBeTruthy();
  fireEvent.click(button('清空'));
  expect(screen.queryByRole('alert')).toBeNull();
});
