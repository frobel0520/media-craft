// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ShakeFrame } from '../lib/shake-path';
import type { SteadyRequest } from '../lib/shake-video';
import type { VideoInfo } from '../lib/video-problem';
import type { VideoRunResult } from '../lib/video-runner';
import { ToolPane } from './ToolPane';
import VideoSteady from './VideoSteady';

const { detectFastFormats, inspectVideo, readShake, steadyVideo, drawSteady } = vi.hoisted(() => ({
  detectFastFormats: vi.fn(), inspectVideo: vi.fn(), readShake: vi.fn(), steadyVideo: vi.fn(), drawSteady: vi.fn(),
}));
vi.mock('../lib/video-compress', async (original) => ({ ...(await original<object>()), detectFastFormats }));
vi.mock('../lib/video-fast', () => ({ inspectVideo }));
vi.mock('../lib/shake-video', () => ({ readShake, steadyVideo }));
vi.mock('../lib/steady-draw', () => ({ drawSteady }));
vi.mock('../lib/video-merge', () => ({ videoThumbnail: vi.fn(), drawFilmstrip: vi.fn() }));

const info: VideoInfo = { codec: 'avc', decodable: true, hasAudio: true, audioDecodable: true, width: 1920, height: 1080, durationSec: 4 };
const made: VideoRunResult = {
  blob: new Blob(['video']), url: 'blob:made', fileName: 'walk-steady.mp4', byteLength: 2048, mimeType: 'video/mp4', durationMs: 1, outputWidth: 1920, outputHeight: 1080,
};
/** 每一格左右晃 `size`（畫面寬度的幾分之幾）。 */
const shaken = (size: number, seen = true): ShakeFrame[] => Array.from({ length: 120 }, (_, index) => ({
  at: index / 30, cut: false, seen, motion: { x: index % 2 ? size : -size, y: 0, angle: 0, zoom: 0 },
}));

beforeEach(() => {
  detectFastFormats.mockReset().mockResolvedValue(new Set(['mp4-h264', 'webm-vp9']));
  inspectVideo.mockReset().mockResolvedValue(info);
  readShake.mockReset().mockResolvedValue(shaken(0.02));
  steadyVideo.mockReset().mockResolvedValue(made);
  drawSteady.mockReset();
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:any', revokeObjectURL: vi.fn() }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ resetTransform: vi.fn() } as never);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const status = () => document.querySelector('.action-bar [role=status]')?.textContent ?? '';
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const request = () => steadyVideo.mock.lastCall![0] as SteadyRequest;
async function open(name = 'walk.mp4') {
  render(<ToolPane active><VideoSteady /></ToolPane>);
  await act(async () => undefined);
  await act(async () => { fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], name, { type: 'video/mp4' })] } }); });
}
async function make() {
  await act(async () => { fireEvent.click(button('產生影片')); });
  await screen.findByRole('link', { name: '下載 MP4' });
}

it('looks at the video by itself, then makes a steady one', async () => {
  await open();
  expect(readShake).toHaveBeenCalledWith(expect.any(File), 4, expect.any(AbortSignal), expect.any(Function));
  expect(screen.getByText(/^寬和高各裁掉 \d+%，再放大回原本的大小。$/)).toBeTruthy();
  await make();
  expect(request()).toMatchObject({ trim: null, size: { width: 1920, height: 1080 }, formatId: 'mp4-h264', quality: 'high' });
  expect(request().plan.moves).toHaveLength(120);
  expect(status()).toContain('完成');
  expect(screen.getByLabelText('完成的影片')).toBeTruthy();
});

it('offers three levels, and a new one needs a new video', async () => {
  readShake.mockResolvedValue(shaken(0.02).map((frame, index) => ({ ...frame, motion: { ...frame.motion, x: 0.012 * Math.cos(index / 5) } })));
  await open();
  const crops: number[] = [];
  for (const level of ['自然', '平穩', '最穩']) {
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(`^${level}`) }));
    await make();
    crops.push(request().plan.crop);
    fireEvent.click(screen.getByRole('radio', { name: /^自然/ }));
    expect(screen.queryByRole('link', { name: '下載 MP4' })).toBeNull();
  }
  expect(crops[0]).toBeLessThan(crops[1]!);
  expect(crops[1]).toBeLessThan(crops[2]!);
});

it('draws the picture that is really on screen, or the original one', async () => {
  let shown: (now: number, frame: { mediaTime: number }) => void = () => undefined;
  Object.assign(HTMLVideoElement.prototype, { requestVideoFrameCallback: (callback: typeof shown) => { shown = callback; return 1; }, cancelVideoFrameCallback: vi.fn() });
  try {
    await open();
    const video = document.querySelector('video')!;
    Object.defineProperties(video, { readyState: { value: 4 }, videoWidth: { value: 1920 }, videoHeight: { value: 1080 }, currentTime: { value: 1.07, writable: true } });
    act(() => shown(0, { mediaTime: 31 / 30 }));
    const [, view, frame, move] = drawSteady.mock.lastCall!;
    expect(view).toEqual({ width: 960, height: 540 });
    expect(frame.seconds).toBeCloseTo(31 / 30);
    fireEvent.click(button('看原本的畫面'));
    expect(button('看原本的畫面').getAttribute('aria-pressed')).toBe('true');
    expect(drawSteady.mock.lastCall![3]).toEqual({ x: 0, y: 0, angle: 0, zoom: 0 });
    await make();
    expect(move).toEqual(request().plan.moves[31]);
  } finally {
    cleanup();
    Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback');
    Reflect.deleteProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback');
  }
});

it('says when there is hardly any shaking, or when it cannot be seen', async () => {
  readShake.mockResolvedValue(shaken(0));
  await open();
  expect(screen.getByText('這部影片本來就很平穩，處理前後差不多。')).toBeTruthy();
  cleanup();
  readShake.mockResolvedValue(shaken(0, false));
  await open();
  expect(screen.getByText(/看不出怎麼晃/)).toBeTruthy();
});

it('can stop while looking, and start again', async () => {
  let signal: AbortSignal | undefined;
  readShake.mockImplementationOnce((_file: File, _seconds: number, given: AbortSignal, onProgress: (percent: number) => void) => {
    signal = given;
    onProgress(40);
    return new Promise(() => undefined);
  });
  await open();
  expect(status()).toBe('正在看畫面怎麼晃 40%');
  fireEvent.click(button('取消'));
  expect(signal!.aborted).toBe(true);
  expect(status()).toBe('已取消');
  expect(screen.queryByRole('button', { name: '產生影片' })).toBeNull();
  await act(async () => { fireEvent.click(button('重新分析')); });
  expect(button('產生影片').disabled).toBe(false);
});

it('explains a file that cannot be used', async () => {
  inspectVideo.mockResolvedValue({ ...info, codec: undefined });
  await open('song.mp4');
  expect(screen.getByRole('alert').textContent).toBe('song.mp4：這個檔案沒有影像。');
  cleanup();
  inspectVideo.mockRejectedValue(new Error('bad'));
  await open('old.mp4');
  expect(screen.getByRole('alert').textContent).toContain('讀不到這部影片');
  expect(readShake).not.toHaveBeenCalled();
});

it('makes a smaller video when asked', async () => {
  await open();
  fireEvent.change(screen.getByLabelText('影片尺寸'), { target: { value: '1280' } });
  await make();
  expect(request().size).toEqual({ width: 1280, height: 720 });
});
