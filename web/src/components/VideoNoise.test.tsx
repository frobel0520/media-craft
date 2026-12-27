// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CleanRequest } from '../lib/video-noise';
import type { VideoInfo } from '../lib/video-problem';
import type { VideoRunResult } from '../lib/video-runner';
import { ToolPane } from './ToolPane';
import VideoNoise from './VideoNoise';

const { detectFastFormats, inspectVideo, framesNear, cleanLast, cleanVideo } = vi.hoisted(() => ({
  detectFastFormats: vi.fn(), inspectVideo: vi.fn(), framesNear: vi.fn(), cleanLast: vi.fn(), cleanVideo: vi.fn(),
}));
vi.mock('../lib/video-compress', async (original) => ({ ...(await original<object>()), detectFastFormats }));
vi.mock('../lib/video-fast', () => ({ inspectVideo }));
vi.mock('../lib/video-noise', () => ({ framesNear, cleanLast, cleanVideo }));
vi.mock('../lib/video-merge', () => ({ videoThumbnail: vi.fn(), drawFilmstrip: vi.fn() }));

const info: VideoInfo = { codec: 'avc', decodable: true, hasAudio: true, audioDecodable: true, width: 1920, height: 1080, durationSec: 20 };
const made: VideoRunResult = {
  blob: new Blob(['video']), url: 'blob:made', fileName: 'night-clean.mp4', byteLength: 2048, mimeType: 'video/mp4', durationMs: 1, outputWidth: 1920, outputHeight: 1080,
};
/** 整張同一個亮度的畫面。 */
const picture = (light: number) => ({ width: 1920, height: 1080, data: new Uint8ClampedArray(2800).fill(light) }) as unknown as ImageData;
const drawn: ImageData[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  drawn.length = 0;
  detectFastFormats.mockReset().mockResolvedValue(new Set(['mp4-h264', 'webm-vp9']));
  inspectVideo.mockReset().mockResolvedValue(info);
  framesNear.mockReset().mockImplementation(async (_file: File, at: number) => [picture(1), picture(Math.round(at * 10))]);
  cleanLast.mockReset().mockImplementation(async (frames: ImageData[]) => picture(frames.at(-1)!.data[0]! + 9));
  cleanVideo.mockReset().mockResolvedValue(made);
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:any', revokeObjectURL: vi.fn() }));
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => { run(); return 0; });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function getContext(this: HTMLCanvasElement) {
    return { canvas: this, putImageData: (image: ImageData) => drawn.push(image) } as unknown as null;
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const status = () => document.querySelector('.action-bar [role=status]')?.textContent ?? '';
const hint = () => document.querySelector('.slide-preview [role=status]')?.textContent ?? '';
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const request = () => cleanVideo.mock.lastCall![0] as CleanRequest;
const pause = () => act(async () => { await vi.advanceTimersByTimeAsync(300); });
async function open(name = 'night.mp4') {
  render(<ToolPane active><VideoNoise /></ToolPane>);
  await act(async () => undefined);
  await act(async () => { fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], name, { type: 'video/mp4' })] } }); });
  await pause();
}
const make = () => act(async () => { fireEvent.click(button('產生影片')); });

it('shows one moment before and after, then makes the whole video', async () => {
  await open();
  expect(framesNear).toHaveBeenCalledWith(expect.any(File), 1, { width: 1920, height: 1080 }, expect.any(AbortSignal));
  expect(cleanLast).toHaveBeenCalledWith([expect.anything(), expect.anything()], 0.8, expect.any(AbortSignal));
  expect(hint()).toBe('產生的影片就是右邊的樣子。');
  expect(drawn.map(({ data }) => data[0])).toEqual(expect.arrayContaining([10, 19]));
  await make();
  expect(request()).toMatchObject({ trim: null, strength: 0.8, size: { width: 1920, height: 1080 }, formatId: 'mp4-h264', quality: 'high' });
  expect(status()).toContain('完成');
  expect(screen.getByLabelText('完成的影片')).toBeTruthy();
  expect(screen.getByRole('link', { name: '下載 MP4' }).getAttribute('download')).toBe('night-clean.mp4');
});

it('looks at another moment once the slider rests, and never mixes two moments', async () => {
  await open();
  let finish: (image: ImageData) => void = () => undefined;
  cleanLast.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const slider = screen.getByRole('slider', { name: /看哪一刻/ });
  for (const value of ['4', '6', '8']) fireEvent.change(slider, { target: { value } });
  drawn.length = 0;
  await pause();
  expect(framesNear).toHaveBeenCalledTimes(2);
  expect(framesNear.mock.lastCall![1]).toBe(8);
  // 右邊還沒算好，左邊也先不換。
  expect(hint()).toBe('正在處理這一刻的畫面…');
  expect(drawn).toEqual([]);
  await act(async () => finish(picture(89)));
  expect(drawn.map(({ data }) => data[0])).toEqual([80, 89]);
  expect(hint()).toBe('產生的影片就是右邊的樣子。');
});

it('cleans the same moment again for another level, and a new level needs a new video', async () => {
  await open();
  await make();
  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /^加強/ })); });
  expect(screen.queryByRole('link', { name: '下載 MP4' })).toBeNull();
  await pause();
  expect(cleanLast.mock.lastCall![1]).toBe(1.4);
  await make();
  expect(request().strength).toBe(1.4);
});

it('says when there is hardly any grain', async () => {
  cleanLast.mockImplementation(async (frames: ImageData[]) => frames.at(-1)!);
  await open();
  expect(hint()).toBe('這部影片的雜訊很少，處理前後差不多。');
});

it('can still make the video when a moment cannot be shown', async () => {
  framesNear.mockRejectedValue(new Error('讀不到影片的畫面'));
  await open();
  expect(hint()).toBe('讀不到影片的畫面');
  await make();
  expect(cleanVideo).toHaveBeenCalled();
});

it('stops when asked, and explains a file that cannot be used', async () => {
  const stop = vi.fn();
  cleanVideo.mockImplementation(({ onProgress, registerAbort }: CleanRequest) => {
    registerAbort(stop);
    onProgress(30);
    return new Promise(() => undefined);
  });
  await open();
  await make();
  expect(status()).toBe('處理中 30%');
  fireEvent.click(button('取消'));
  expect(stop).toHaveBeenCalled();
  expect(status()).toBe('已取消');
  cleanup();
  inspectVideo.mockResolvedValue({ ...info, codec: undefined });
  await open('song.mp4');
  expect(screen.getByRole('alert').textContent).toBe('song.mp4：這個檔案沒有影像。');
});
