// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { SplitRequest } from '../lib/media-split';
import MediaSplit from './MediaSplit';

const { readSplitSource, splitMedia, splitExactly, inspectVideo, detectFastFormats, saveFile } = vi.hoisted(() => ({
  readSplitSource: vi.fn(), splitMedia: vi.fn(), splitExactly: vi.fn(), inspectVideo: vi.fn(), detectFastFormats: vi.fn(), saveFile: vi.fn(),
}));
vi.mock('../lib/media-split', () => ({ readSplitSource, splitMedia }));
vi.mock('../lib/media-split-exact', () => ({ splitExactly }));
vi.mock('../lib/video-fast', () => ({ inspectVideo }));
vi.mock('../lib/save-file', () => ({ saveFile }));
vi.mock('../lib/video-compress', async (original) => ({ ...(await original<object>()), detectFastFormats }));
vi.mock('./Filmstrip', () => ({ Filmstrip: () => null }));

/** 每 4 秒有一個可以分開的地方。 */
const points = (durationSec: number) => {
  const times = Array.from({ length: Math.ceil(durationSec / 4) }, (_, index) => index * 4);
  return { times, bytes: times.map((time) => time * 1e6), durationSec, totalBytes: durationSec * 1e6 };
};
const info = { codec: 'avc', decodable: true, hasAudio: true, audioDecodable: true, width: 1280, height: 720, durationSec: 150 };

beforeEach(() => {
  for (const mock of [readSplitSource, splitMedia, splitExactly, inspectVideo, detectFastFormats, saveFile]) mock.mockReset();
  readSplitSource.mockResolvedValue({ container: 'mp4', startSec: 0, hasAudio: true, problem: '', points: points(150) });
  inspectVideo.mockResolvedValue(info);
  detectFastFormats.mockResolvedValue(new Set(['mp4-h264']));
  const produce = async ({ parts, onPart }: SplitRequest) => parts.forEach((_, index) => onPart(new File(['x'], `clip-0${index + 1}.mp4`), index));
  splitMedia.mockImplementation(produce);
  splitExactly.mockImplementation(produce);
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: vi.fn() }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open(kind: 'video' | 'audio' = 'video') {
  render(<MediaSplit kind={kind} />);
  const file = new File(['x'], kind === 'video' ? 'clip.mp4' : 'talk.mp3', { type: kind === 'video' ? 'video/mp4' : 'audio/mpeg' });
  await act(async () => fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } }));
  await vi.waitFor(() => expect(screen.queryByText('正在讀取檔案…')).toBeNull());
}
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const choose = (name: RegExp) => fireEvent.click(screen.getByRole('radio', { name }));
const start = async () => act(async () => fireEvent.click(button('開始分段')));
const status = () => screen.getByRole('status').textContent;
const ranges = (request: SplitRequest) => request.parts.map(({ startSec, endSec }) => [startSec, endSec]);

it('shows the parts first, then offers every file and a ZIP', async () => {
  await open();
  expect(status()).toBe('會切成 3 段，每段 0:30.0–1:00.0');
  expect(screen.getByText('clip-02.mp4')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '下載 clip-02.mp4' })).toBeNull();
  await start();
  expect(ranges(splitMedia.mock.lastCall![0])).toEqual([[0, 60], [60, 120], [120, 150]]);
  expect(status()).toMatch(/^完成 3 段/);
  fireEvent.click(button('下載 clip-02.mp4'));
  expect(saveFile.mock.lastCall![0].name).toBe('clip-02.mp4');
  expect(button('下載 3 段（ZIP）')).toBeTruthy();
  // 改了分法，先前的結果就不再提供下載。
  choose(/平均分配/);
  expect(screen.queryByRole('button', { name: /下載/ })).toBeNull();
  expect(status()).toBe('會切成 2 段，每段 1:12.0–1:18.0');
});

it('splits at pasted chapters and says which line is wrong', async () => {
  await open();
  choose(/自己選/);
  expect(status()).toBe('還沒有分開，請先選從哪裡分開');
  expect(button('開始分段').disabled).toBe(true);
  const box = screen.getByLabelText(/從哪裡分開/);
  fireEvent.change(box, { target: { value: '0:00 開場\n開始介紹' } });
  expect(status()).toMatch('第 2 行看不懂');
  fireEvent.change(box, { target: { value: '0:00 開場\n0:41 介紹' } });
  document.querySelector('video')!.currentTime = 20.04;
  fireEvent.click(button('從目前的畫面分開'));
  expect((box as HTMLTextAreaElement).value).toBe('0:00 開場\n0:20.0 \n0:41 介紹\n');
  await start();
  expect(splitMedia.mock.lastCall![0].parts).toEqual([
    { startSec: 0, endSec: 20, title: '開場' }, { startSec: 20, endSec: 40, title: '' }, { startSec: 40, endSec: 150, title: '介紹' },
  ]);
});

it('compresses again only when exact cuts are chosen', async () => {
  await open();
  choose(/自己選/);
  fireEvent.change(screen.getByLabelText(/從哪裡分開/), { target: { value: '0:41' } });
  expect(screen.getByText('會提早到最近可以分開的畫面，最多 4.0 秒')).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/切點/), { target: { value: 'exact' } });
  await start();
  expect(splitMedia).not.toHaveBeenCalled();
  expect(splitExactly.mock.lastCall![0]).toMatchObject({ formatId: 'mp4-h264', parts: [{ startSec: 0, endSec: 41 }, { startSec: 41, endSec: 150 }] });
});

it('has to compress again when no part can play on its own, so it cannot promise a file size', async () => {
  readSplitSource.mockResolvedValue({ container: 'mp4', startSec: 0, hasAudio: true, problem: '這部影片只能從頭開始播放', points: { ...points(150), times: [0], bytes: [0] } });
  await open();
  expect(screen.getByText(/所以每一段都會重新壓縮/)).toBeTruthy();
  await start();
  expect(ranges(splitExactly.mock.lastCall![0])).toEqual([[0, 60], [60, 120], [120, 150]]);
  choose(/檔案大小/);
  expect(status()).toBe('這部影片只能從頭開始播放，不能依檔案大小分段，請改用其他分法');
});

it('still splits a video that the browser cannot play', async () => {
  inspectVideo.mockResolvedValue({ ...info, decodable: false });
  await open();
  expect(screen.getByText('這個瀏覽器不能播放這部影片，但仍然可以切開。')).toBeTruthy();
  await start();
  expect(status()).toMatch(/^完成 3 段/);
});

it('splits a recording by size, and starts with a length shorter than the recording', async () => {
  readSplitSource.mockResolvedValue({ container: 'mp3', startSec: 0, hasAudio: true, problem: '', points: points(100) });
  await open('audio');
  expect(inspectVideo).not.toHaveBeenCalled();
  expect(status()).toBe('會切成 2 段，每段 0:40.0–1:00.0');
  choose(/檔案大小/);
  expect(screen.queryByLabelText(/切點/)).toBeNull();
  await start();
  expect(ranges(splitMedia.mock.lastCall![0])).toEqual([[0, 24], [24, 48], [48, 72], [72, 96], [96, 100]]);
});

it('cancels, and reports a file that cannot be read', async () => {
  splitMedia.mockImplementation(({ signal }: SplitRequest) => new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); }));
  await open();
  await start();
  fireEvent.click(button('取消'));
  await act(async () => undefined);
  expect(splitMedia.mock.lastCall![0].signal.aborted).toBe(true);
  expect(status()).toMatch(/^已取消。會切成 3 段/);
  cleanup();
  readSplitSource.mockRejectedValue(new Error('Unsupported format'));
  await open();
  expect(screen.getByRole('alert').textContent).toBe('讀不到這個檔案，可能是不支援的格式，或檔案已經損毀');
});
