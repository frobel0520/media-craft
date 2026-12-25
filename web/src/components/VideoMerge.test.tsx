// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { MergeRequest } from '../lib/video-merge';
import type { VideoInfo } from '../lib/video-problem';
import type { VideoRunResult } from '../lib/video-runner';
import { FEATURES } from '../lib/features';
import { CurrentEntry, entryFor } from './ToolPane';
import { VideoMerge } from './VideoMerge';

const { detectFastFormats, inspectVideo, mergeVideos, readCopySpec, joinVideos, revoke } = vi.hoisted(() => ({
  detectFastFormats: vi.fn(), inspectVideo: vi.fn(), mergeVideos: vi.fn(), readCopySpec: vi.fn(), joinVideos: vi.fn(), revoke: vi.fn(),
}));
vi.mock('../lib/video-compress', async (original) => ({ ...(await original<object>()), detectFastFormats }));
vi.mock('../lib/video-fast', () => ({ inspectVideo }));
vi.mock('../lib/video-copy', () => ({ readCopySpec, joinVideos }));
vi.mock('../lib/video-merge', () => ({ mergeVideos, videoThumbnail: vi.fn(), drawFilmstrip: vi.fn() }));

const info: VideoInfo = { codec: 'avc', decodable: true, hasAudio: true, audioDecodable: true, width: 1280, height: 720, durationSec: 60 };
const merged: VideoRunResult = {
  blob: new Blob(['video']), url: 'blob:merged', fileName: 'a-merged.mp4', byteLength: 2048, mimeType: 'video/mp4', durationMs: 1, outputWidth: 1280, outputHeight: 720,
};

beforeEach(() => {
  for (const mock of [detectFastFormats, inspectVideo, mergeVideos, readCopySpec, joinVideos, revoke]) mock.mockReset();
  detectFastFormats.mockResolvedValue(new Set(['mp4-h264', 'webm-vp9']));
  inspectVideo.mockImplementation(async (file: File) => (file.name.startsWith('bad') ? null : info));
  mergeVideos.mockResolvedValue(merged);
  readCopySpec.mockResolvedValue(null);
  joinVideos.mockResolvedValue(merged);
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
  expect(request().clips.map(({ file }) => file.name)).toEqual(['b.mp4', 'a.mp4']);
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
  fireEvent.change(screen.getByLabelText(/^音量/), { target: { value: '-14' } });
  fireEvent.click(button('合併影片'));
  await screen.findByRole('link', { name: '下載 MP4' });
  expect(request().loudness).toBe(-14);
  fireEvent.click(screen.getByLabelText('保留聲音'));
  expect(screen.queryByLabelText(/^音量/)).toBeNull();
  mergeVideos.mockResolvedValue({ ...merged, mimeType: 'video/webm' });
  fireEvent.click(button('合併影片'));
  await screen.findByRole('link', { name: '下載 WebM' });
  expect(request()).toMatchObject({ width: 1080, height: 1920, fit: 'cover', formatId: 'webm-vp9', audioBitsPerSecond: 0, loudness: null });
});

describe('transitions', () => {
  const kind = () => screen.getByLabelText<HTMLSelectElement>('兩部之間');

  it('passes the transition on and says how it changes the length', async () => {
    await open('a.mp4', 'b.mp4', 'c.mp4');
    expect(screen.queryByLabelText(/^轉場長度/)).toBeNull();
    fireEvent.change(kind(), { target: { value: 'fade' } });
    expect(screen.getByText('前後兩部會重疊，總長少 2 秒；聲音也一起換過去')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('3 部影片，共 2:58');
    fireEvent.change(screen.getByLabelText(/^轉場長度/), { target: { value: '0.5' } });
    fireEvent.click(button('合併影片'));
    await screen.findByRole('link', { name: '下載 MP4' });
    expect(request().transition).toEqual({ kind: 'fade', seconds: 0.5 });
    fireEvent.change(kind(), { target: { value: 'black' } });
    expect(screen.queryByRole('link', { name: /下載/ })).toBeNull();
    expect(screen.getByText('聲音也會先變小再變大')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('3 部影片，共 3:00');
  });

  it('says so when a video is too short for the whole transition', async () => {
    inspectVideo.mockResolvedValue({ ...info, durationSec: 1 });
    await open('a.mp4', 'b.mp4');
    fireEvent.change(kind(), { target: { value: 'push' } });
    expect(screen.getByText('前後兩部會重疊，總長少 0.5 秒；聲音也一起換過去；太短的影片，轉場會縮短')).toBeTruthy();
  });

  it('starts with a fade when opened as its own feature, even when the videos could be joined as they are', async () => {
    readCopySpec.mockResolvedValue({ extension: 'webm', video: 'A', audio: 'S' });
    const feature = FEATURES.find(({ title }) => title === '影片加轉場')!;
    render(<CurrentEntry value={entryFor(feature)}><VideoMerge /></CurrentEntry>);
    await act(async () => undefined);
    await add('a.webm', 'b.webm');
    expect(kind().value).toBe('fade');
    // 直接接合不會加轉場，長度也不變。
    fireEvent.click(screen.getByRole('radio', { name: /直接接合/ }));
    expect(screen.getByRole('status').textContent).toBe('2 部影片，共 2:00');
    fireEvent.click(button('合併影片'));
    await screen.findByRole('link', { name: '下載 MP4' });
    expect(joinVideos).toHaveBeenCalled();
    expect(mergeVideos).not.toHaveBeenCalled();
  });
});

describe('joining without compressing again', () => {
  const mode = (name: RegExp) => screen.getByRole<HTMLButtonElement>('radio', { name });
  beforeEach(() => {
    readCopySpec.mockImplementation(async (file: File) => ({ extension: 'webm', video: file.name.startsWith('other') ? 'B' : 'A', audio: 'S' }));
    joinVideos.mockResolvedValue({ ...merged, mimeType: 'video/webm', fileName: 'a-merged.webm' });
  });

  it('is the default when every video matches, and hides the settings that would not apply', async () => {
    await open('a.webm', 'b.webm');
    expect(mode(/直接接合/).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByLabelText('輸出尺寸')).toBeNull();
    expect(screen.getByText('輸出 1280 × 720 的 WebM，約 200 B')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('保留聲音'));
    fireEvent.click(button('合併影片'));
    await screen.findByRole('link', { name: '下載 WebM' });
    expect(mergeVideos).not.toHaveBeenCalled();
    expect(joinVideos.mock.lastCall![0]).toMatchObject({ extension: 'webm', keepAudio: false });
    expect(joinVideos.mock.lastCall![0].files.map(({ name }: File) => name)).toEqual(['a.webm', 'b.webm']);
  });

  it('lets the user compress anyway', async () => {
    await open('a.webm', 'b.webm');
    fireEvent.click(mode(/重新壓縮/));
    fireEvent.change(screen.getByLabelText('輸出尺寸'), { target: { value: '720p' } });
    fireEvent.click(button('合併影片'));
    await screen.findByRole('link', { name: '下載 MP4' });
    expect(joinVideos).not.toHaveBeenCalled();
  });

  it('falls back with the reason while one video differs or is trimmed, then comes back', async () => {
    await open('a.webm', 'other.webm');
    expect(mode(/直接接合/).disabled).toBe(true);
    expect(screen.getByText('第 2 部的影像規格和第 1 部不同，要重新壓縮')).toBeTruthy();
    fireEvent.click(button('移除第 2 部'));
    await add('b.webm');
    expect(mode(/直接接合/).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(button('剪第 2 部的頭尾'));
    fireEvent.change(screen.getByLabelText('開始秒數'), { target: { value: '3' } });
    fireEvent.click(button('套用'));
    expect(screen.getByText('第 2 部剪過頭尾，要重新壓縮')).toBeTruthy();
    expect(screen.getByLabelText('輸出尺寸')).toBeTruthy();
  });

  it('points to the other way when joining fails', async () => {
    joinVideos.mockRejectedValue(new Error('Timestamps cannot be smaller'));
    await open('a.webm', 'b.webm');
    fireEvent.click(button('合併影片'));
    expect((await screen.findByRole('alert')).textContent).toBe('無法直接接合，請改選「重新壓縮」');
  });
});

it('merges only the kept part of a trimmed video, and can go back to the whole one', async () => {
  await open('a.mp4', 'b.mp4');
  fireEvent.click(button('合併影片'));
  await screen.findByRole('link', { name: '下載 MP4' });
  const trimSecond = () => fireEvent.click(button('剪第 2 部的頭尾'));
  const type = (label: string, value: string) => {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fireEvent.blur(screen.getByLabelText(label));
  };

  // 沒有改就不用重做。
  trimSecond();
  fireEvent.click(button('套用'));
  expect(screen.getByRole('link', { name: '下載 MP4' })).toBeTruthy();

  trimSecond();
  type('開始秒數', '10.5');
  type('結束秒數', '25');
  fireEvent.click(button('套用'));
  expect(screen.queryByRole('link', { name: /下載/ })).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('第 2 部剪成 14.5 秒');
  expect(screen.getByText('0:10.5 – 0:25.0')).toBeTruthy();
  expect(screen.getByText('2 部影片，共 1:14')).toBeTruthy();

  // 換了順序，剪的範圍要跟著那部影片。
  fireEvent.click(button('把第 2 部往前移'));
  fireEvent.click(button('合併影片'));
  await screen.findByRole('link', { name: '下載 MP4' });
  expect(request().clips.map(({ file, trim }) => [file.name, trim])).toEqual([['b.mp4', { startSec: 10.5, endSec: 25 }], ['a.mp4', null]]);

  fireEvent.click(button('剪第 1 部的頭尾'));
  fireEvent.click(button('恢復整部'));
  expect(screen.getByText('2 部影片，共 2:00')).toBeTruthy();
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
