// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { LayoutRequest } from '../lib/video-layout';
import type { VideoInfo } from '../lib/video-problem';
import type { VideoRunResult } from '../lib/video-runner';
import { ToolPane } from './ToolPane';
import VideoLayout from './VideoLayout';

const { detectFastFormats, inspectVideo, layoutVideos } = vi.hoisted(() => ({ detectFastFormats: vi.fn(), inspectVideo: vi.fn(), layoutVideos: vi.fn() }));
vi.mock('../lib/video-compress', async (original) => ({ ...(await original<object>()), detectFastFormats }));
vi.mock('../lib/video-fast', () => ({ inspectVideo }));
vi.mock('../lib/video-layout', () => ({ layoutVideos }));
vi.mock('../lib/video-merge', () => ({ videoThumbnail: vi.fn(), drawFilmstrip: vi.fn() }));

const info: VideoInfo = { codec: 'avc', decodable: true, hasAudio: true, audioDecodable: true, width: 1280, height: 720, durationSec: 60 };
const made: VideoRunResult = {
  blob: new Blob(['video']), url: 'blob:made', fileName: 'a-combined.mp4', byteLength: 2048, mimeType: 'video/mp4', durationMs: 1, outputWidth: 1920, outputHeight: 540,
};

beforeEach(() => {
  detectFastFormats.mockReset().mockResolvedValue(new Set(['mp4-h264', 'webm-vp9']));
  inspectVideo.mockReset().mockImplementation(async (file: File) => (
    file.name.startsWith('quiet') ? { ...info, hasAudio: false, audioDecodable: false, durationSec: 20 } : { ...info, durationSec: file.name.startsWith('long') ? 90 : 60 }
  ));
  layoutVideos.mockReset().mockResolvedValue(made);
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:any', revokeObjectURL: vi.fn() }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function add(...names: string[]) {
  const files = names.map((name) => new File(['x'.repeat(100)], name, { type: 'video/mp4' }));
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } });
  await vi.waitFor(() => expect(screen.queryByText(/正在讀取/)).toBeNull());
}
async function open(part: string | undefined, ...names: string[]) {
  render(<ToolPane active entry={part ? { part } : undefined}><VideoLayout /></ToolPane>);
  await act(async () => undefined);
  await add(...names);
}
const status = () => screen.getByRole('status').textContent;
const build = () => screen.getByRole<HTMLButtonElement>('button', { name: '產生影片' });
const choose = (name: RegExp, value: string) => fireEvent.change(screen.getByRole('combobox', { name }), { target: { value } });
const request = () => layoutVideos.mock.lastCall![0] as LayoutRequest;

it('needs two videos, then puts them side by side with the first one heard', async () => {
  await open(undefined, 'a.mp4');
  expect(status()).toBe('請再加入至少一部影片');
  expect(build().disabled).toBe(true);
  await add('long.mp4');
  expect(status()).toBe('2 部影片，輸出 1:30');
  fireEvent.change(screen.getByLabelText('第 1 部的文字'), { target: { value: ' 前 ' } });
  fireEvent.click(build());
  expect((await screen.findByRole<HTMLAnchorElement>('link', { name: '下載 MP4' })).download).toBe('a-combined.mp4');
  const { clips, plan, ending, hidesEnded } = request();
  expect(clips.map(({ label, volume }) => [label, volume])).toEqual([['前', 1], ['', 0]]);
  expect([plan.width, plan.height, ending, hidesEnded]).toEqual([1920, 540, 'longest', false]);
});

it('opens as picture in picture from the home page, with every sound and the length of the first video', async () => {
  await open('inset', 'a.mp4', 'long.mp4');
  expect(screen.getByRole('radio', { name: /子母畫面/ }).getAttribute('aria-checked')).toBe('true');
  expect(status()).toBe('2 部影片，輸出 1:00');
  fireEvent.change(screen.getByLabelText('第 2 部的音量'), { target: { value: '40' } });
  choose(/位置/, 'top-left');
  fireEvent.click(build());
  await screen.findByRole('link', { name: '下載 MP4' });
  expect(request()).toMatchObject({ ending: 'first', hidesEnded: true });
  expect(request().clips.map(({ volume }) => volume)).toEqual([1, 0.4]);
  expect(request().plan.cells[1]).toMatchObject({ x: 22, y: 22 });
  await add('b.mp4');
  expect(status()).toBe('子母畫面只用兩部，請移除 1 部');
  expect(build().disabled).toBe(true);
});

it('keeps the chosen sound with its video when the order changes', async () => {
  await open(undefined, 'a.mp4', 'long.mp4', 'quiet.mp4');
  expect(screen.getByRole<HTMLOptionElement>('option', { name: '只用第 3 部（沒有聲音）' }).disabled).toBe(true);
  choose(/^聲音/, screen.getByRole<HTMLOptionElement>('option', { name: '只用第 2 部' }).value);
  fireEvent.click(screen.getByRole('button', { name: '把第 2 部往前移' }));
  choose(/^播到/, 'shortest');
  expect(status()).toBe('3 部影片，輸出 0:20');
  fireEvent.click(build());
  await screen.findByRole('link', { name: '下載 MP4' });
  expect(request().clips.map(({ file, volume }) => [file.name, volume])).toEqual([['long.mp4', 1], ['a.mp4', 0], ['quiet.mp4', 0]]);
});

it('can be cancelled, and explains what went wrong', async () => {
  await open(undefined, 'a.mp4', 'b.mp4');
  const stop = vi.fn();
  layoutVideos.mockImplementationOnce(({ registerAbort }: LayoutRequest) => new Promise(() => { registerAbort(stop); }));
  await act(async () => { fireEvent.click(build()); });
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(stop).toHaveBeenCalled();
  expect(status()).toBe('已取消');
  layoutVideos.mockRejectedValueOnce(new Error('讀不到影片的畫面'));
  await act(async () => { fireEvent.click(build()); });
  expect(screen.getByRole('alert').textContent).toBe('讀不到影片的畫面');
});
