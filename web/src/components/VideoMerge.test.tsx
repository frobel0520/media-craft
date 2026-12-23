// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { MergeRequest } from '../lib/video-merge';
import type { VideoInfo } from '../lib/video-problem';
import type { VideoRunResult } from '../lib/video-runner';
import { VideoMerge } from './VideoMerge';

const { detectFastFormats, inspectVideo, mergeVideos, revoke } = vi.hoisted(() => ({
  detectFastFormats: vi.fn(), inspectVideo: vi.fn(), mergeVideos: vi.fn(), revoke: vi.fn(),
}));
vi.mock('../lib/video-compress', async (original) => ({ ...(await original<object>()), detectFastFormats }));
vi.mock('../lib/video-fast', () => ({ inspectVideo }));
vi.mock('../lib/video-merge', () => ({ mergeVideos, videoThumbnail: vi.fn() }));

const info: VideoInfo = { codec: 'avc', decodable: true, hasAudio: true, audioDecodable: true, width: 1280, height: 720, durationSec: 60 };
const merged: VideoRunResult = {
  url: 'blob:merged', fileName: 'a-merged.mp4', byteLength: 2048, mimeType: 'video/mp4', durationMs: 1, outputWidth: 1280, outputHeight: 720,
};

beforeEach(() => {
  for (const mock of [detectFastFormats, inspectVideo, mergeVideos, revoke]) mock.mockReset();
  detectFastFormats.mockResolvedValue(new Set(['mp4-h264', 'webm-vp9']));
  inspectVideo.mockImplementation(async (file: File) => (file.name.startsWith('bad') ? null : info));
  mergeVideos.mockResolvedValue(merged);
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:any', revokeObjectURL: revoke }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open(...names: string[]) {
  render(<VideoMerge />);
  await act(async () => undefined);
  if (names.length > 0) await add(...names);
}
async function add(...names: string[]) {
  const files = names.map((name) => new File(['x'.repeat(100)], name, { type: 'video/mp4' }));
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } });
  await vi.waitFor(() => expect(screen.queryByText(/正在讀取/)).toBeNull());
}
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const request = () => mergeVideos.mock.lastCall![0] as MergeRequest;

it('needs two videos, then merges them in the chosen order and offers the download', async () => {
  await open('b.mp4');
  expect(button('合併影片').disabled).toBe(true);
  expect(screen.getByRole('status').textContent).toBe('請再加入至少一部影片');
  await add('a.mp4');
  fireEvent.click(button('依檔名排序'));
  fireEvent.click(button('把第 1 部往後移'));
  fireEvent.click(button('合併影片'));
  const link = await screen.findByRole<HTMLAnchorElement>('link', { name: '下載 MP4' });
  expect(link.download).toBe('a-merged.mp4');
  expect(request().files.map(({ name }) => name)).toEqual(['b.mp4', 'a.mp4']);
  expect(request()).toMatchObject({ width: 1280, height: 720, fit: 'contain', formatId: 'mp4-h264' });
  expect(request().audioBitsPerSecond).toBeGreaterThan(0);
});

it('drops the finished video when a setting changes, and passes the new settings on', async () => {
  await open('a.mp4', 'b.mp4');
  fireEvent.click(button('合併影片'));
  await screen.findByRole('link', { name: '下載 MP4' });
  fireEvent.change(screen.getByLabelText('輸出尺寸'), { target: { value: 'portrait' } });
  expect(screen.queryByRole('link', { name: /下載/ })).toBeNull();
  expect(revoke).toHaveBeenCalledWith('blob:merged');
  fireEvent.change(screen.getByLabelText('比例不同的影片'), { target: { value: 'cover' } });
  fireEvent.change(screen.getByLabelText('輸出格式'), { target: { value: 'webm-vp9' } });
  fireEvent.click(screen.getByLabelText('保留聲音'));
  fireEvent.click(button('合併影片'));
  await screen.findByRole('link', { name: '下載 WebM' });
  expect(request()).toMatchObject({ width: 1080, height: 1920, fit: 'cover', formatId: 'webm-vp9', audioBitsPerSecond: 0 });
});

it('adds the readable videos and names the ones it could not add', async () => {
  await open('a.mp4', 'bad.mp4', 'b.mp4');
  expect(screen.getByRole('alert').textContent).toMatch(/^bad\.mp4：.*讀不到/);
  expect(button('合併影片').disabled).toBe(false);
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
});

it('says so when none of the files could be added', async () => {
  await open('bad.mp4');
  expect(screen.getByRole('alert').textContent).toContain('bad.mp4');
  expect(screen.queryByRole('button', { name: '合併影片' })).toBeNull();
});

it('stops on cancel and ignores what the cancelled run reports later', async () => {
  let finish!: (result: VideoRunResult) => void;
  const stop = vi.fn();
  mergeVideos.mockImplementation((req: MergeRequest) => {
    req.registerAbort(stop);
    return new Promise((resolve) => (finish = resolve));
  });
  await open('a.mp4', 'b.mp4');
  fireEvent.click(button('合併影片'));
  await vi.waitFor(() => expect(mergeVideos).toHaveBeenCalled());
  act(() => request().onProgress(40));
  expect(screen.getByRole('status').textContent).toBe('處理中 40%');
  fireEvent.click(button('取消'));
  expect(stop).toHaveBeenCalled();
  await act(async () => {
    request().onProgress(80);
    finish(merged);
  });
  expect(screen.getByRole('status').textContent).toBe('已取消');
  expect(screen.queryByRole('link', { name: /下載/ })).toBeNull();
  expect(revoke).toHaveBeenCalledWith('blob:merged');
});

it('explains a failure and lets the user try again', async () => {
  mergeVideos.mockRejectedValueOnce(new Error('EncodingError: boom'));
  await open('a.mp4', 'b.mp4');
  fireEvent.click(button('合併影片'));
  expect((await screen.findByRole('alert')).textContent).toBe('無法合併影片，請重試，或改選較小的尺寸或其他格式');
  expect(button('合併影片').disabled).toBe(false);
});

it('refuses a result that would not fit in memory', async () => {
  inspectVideo.mockResolvedValue({ ...info, width: 3840, height: 2160, durationSec: 1800 });
  render(<VideoMerge />);
  await act(async () => undefined);
  const big = (name: string) => Object.defineProperty(new File(['x'], name, { type: 'video/mp4' }), 'size', { value: 20 * 1024 ** 3 });
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [big('a.mp4'), big('b.mp4')] } });
  expect((await screen.findByRole('alert')).textContent).toMatch(/超過 1\.50 GB 的上限/);
  expect(button('合併影片').disabled).toBe(true);
});

it('uses the format this browser can write, and says so when there is none', async () => {
  detectFastFormats.mockResolvedValue(new Set(['webm-vp9']));
  await open('a.mp4', 'b.mp4');
  expect(screen.getByLabelText<HTMLSelectElement>('輸出格式').value).toBe('webm-vp9');
  cleanup();
  detectFastFormats.mockResolvedValue(new Set());
  await open();
  expect(screen.getByRole('alert').textContent).toContain('無法合併影片');
});
