// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Song } from '../lib/song-tags';
import SongTagsWorkbench from './SongTagsWorkbench';

const mocks = vi.hoisted(() => ({ readSong: vi.fn(), writeSong: vi.fn(), saveFile: vi.fn(), makeCover: vi.fn(), zipBlobs: vi.fn() }));
vi.mock('../lib/song-tags', async (original) => ({ ...await original<object>(), readSong: mocks.readSong, writeSong: mocks.writeSong }));
vi.mock('../lib/save-file', () => ({ saveFile: mocks.saveFile }));
vi.mock('../lib/cover-image', () => ({ COVER_ACCEPT: 'image/*', makeCover: mocks.makeCover }));
vi.mock('../lib/zip-blob', () => ({ zipBlobs: mocks.zipBlobs }));

const EMPTY = { title: '', artist: '', album: '', albumArtist: '', track: '', year: '', genre: '' };
const NEW_COVER = { mimeType: 'image/jpeg', data: Uint8Array.of(9), width: 1, height: 1 };

beforeEach(() => {
  URL.createObjectURL = () => 'blob:x';
  URL.revokeObjectURL = () => undefined;
  HTMLDialogElement.prototype.showModal = function open() { this.open = true; };
  HTMLDialogElement.prototype.close = function close() { this.open = false; };
  mocks.writeSong.mockImplementation(async () => new Blob(['new'], { type: 'audio/mpeg' }));
  mocks.zipBlobs.mockResolvedValue(new Blob(['zip']));
  mocks.makeCover.mockResolvedValue(NEW_COVER);
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

async function open(songs: Record<string, Partial<Song['texts']>>, cover: Song['cover'] = null) {
  for (const texts of Object.values(songs)) mocks.readSong.mockResolvedValueOnce({ kind: 'MP3', texts: { ...EMPTY, ...texts }, cover });
  const { container } = render(<SongTagsWorkbench />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: Object.keys(songs).map((name) => new File(['x'], name, { type: 'audio/mpeg' })) } });
  await screen.findByText(`已加入 ${Object.keys(songs).length} 首`);
  await screen.findAllByRole('button', { name: /^下載/ });
}
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });

it('writes only the fields that changed', async () => {
  await open({ 'a.mp3': { title: 'Old', artist: 'Someone' } });
  expect(button('下載 MP3').disabled).toBe(true);
  type('歌名', 'New ');
  type('演出者', 'Someone ');
  type('曲目編號', 'x');
  expect(screen.getByRole('alert').textContent).toContain('曲目編號請填數字');
  expect(button('下載 MP3').disabled).toBe(true);
  type(/^曲目編號/, '03');
  fireEvent.click(button('下載 MP3'));
  await waitFor(() => expect(mocks.saveFile).toHaveBeenCalledOnce());
  expect(mocks.writeSong.mock.calls[0]![2]).toEqual({ texts: { title: 'New', track: '3' } });
  expect(mocks.saveFile.mock.calls[0]![0].name).toBe('a.mp3');
  expect(screen.getByText('已下載')).toBeTruthy();
});

it('edits every song at once and puts the changed ones in a ZIP', async () => {
  await open({ '10 - B.mp3': { album: 'Two', year: '2001' }, '02 - A.mp3': { album: 'One', year: '2001' } });
  const rows = () => screen.getAllByRole('listitem');
  expect(rows().map((row) => row.querySelector('.song-row__name')!.textContent)).toEqual(['02 - A.mp3', '10 - B.mp3']);
  expect(screen.getByLabelText<HTMLInputElement>('專輯').placeholder).toBe('各首不同');
  expect(screen.getByLabelText<HTMLInputElement>('年份').value).toBe('2001');
  type('專輯', 'Same');
  fireEvent.click(button('依檔名填寫'));
  expect(screen.getByLabelText<HTMLInputElement>('02 - A.mp3 的歌名').value).toBe('A');
  fireEvent.click(button('依順序編號'));
  fireEvent.change(screen.getByLabelText('封面圖片'), { target: { files: [new File(['p'], 'c.png', { type: 'image/png' })] } });
  await screen.findByLabelText('裁成正方形');

  fireEvent.click(button('編輯 10 - B.mp3 的全部資訊'));
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.change(dialog.getByLabelText('類型'), { target: { value: '爵士' } });
  fireEvent.click(dialog.getByRole('button', { name: '完成' }));
  fireEvent.click(button('下載 2 首（ZIP）'));
  await screen.findByText('已下載 2 首');
  expect(mocks.writeSong.mock.calls.map(([, , change]) => change)).toEqual([
    { texts: { title: 'A', album: 'Same', track: '1/2' }, cover: NEW_COVER },
    { texts: { title: 'B', album: 'Same', track: '2/2', genre: '爵士' }, cover: NEW_COVER },
  ]);
});

it('repairs names saved in an old encoding', async () => {
  const garbled = String.fromCharCode(0xb4, 0xfa, 0xb8, 0xd5);
  await open({ 'a.mp3': { title: garbled, artist: 'Björk' } });
  expect(screen.getByText('測試')).toBeTruthy();
  fireEvent.click(button('修正亂碼'));
  expect(screen.getByLabelText<HTMLInputElement>('歌名').value).toBe('測試');
  expect(screen.getByLabelText<HTMLInputElement>('演出者').value).toBe('Björk');
  expect(screen.queryByRole('button', { name: '修正亂碼' })).toBeNull();
});

it('saves the cover as a picture, and explains a file that cannot be written', async () => {
  await open({ 'a.mp3': {} }, { mimeType: 'image/png', data: Uint8Array.of(1) });
  fireEvent.click(button('下載封面'));
  expect(mocks.saveFile.mock.calls[0]![0].name).toBe('a-cover.png');
  fireEvent.click(button('移除封面'));
  mocks.writeSong.mockRejectedValueOnce(new Error('這個檔案的資訊格式比較特別，無法修改'));
  fireEvent.click(button('下載 MP3'));
  expect((await screen.findByRole('alert')).textContent).toBe('a.mp3：這個檔案的資訊格式比較特別，無法修改');
  expect(mocks.writeSong.mock.calls[0]![2]).toEqual({ texts: {}, cover: null });
});
