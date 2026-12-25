// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FEATURES } from '../lib/features';
import type { VideoInfo } from '../lib/video-problem';
import { CurrentEntry, entryFor } from './ToolPane';
import VideoBatch from './VideoBatch';

const { inspectVideo, processBatchVideo } = vi.hoisted(() => ({ inspectVideo: vi.fn(), processBatchVideo: vi.fn() }));
vi.mock('../lib/video-fast', () => ({ inspectVideo }));
vi.mock('../lib/video-merge', () => ({ videoThumbnail: async () => null }));
vi.mock('../lib/video-batch', async (original) => ({ ...(await original<object>()), processBatchVideo }));
vi.mock('../lib/video-compress', async (original) => ({ ...(await original<object>()), detectFastFormats: async () => new Set(['mp4-h264']) }));

const info: VideoInfo = { codec: 'avc', decodable: true, hasAudio: true, audioDecodable: true, width: 640, height: 360, durationSec: 10 };
const output = (name: string) => ({
  blob: new Blob(['ab']), url: `blob:${name}`, fileName: name.replace(/\.\w+$/, '-craft.mp4'), byteLength: 2, mimeType: 'video/mp4', durationMs: 1, outputWidth: 640, outputHeight: 360,
});
const saved: string[] = [];
const revoked: string[] = [];

beforeEach(() => {
  saved.length = 0;
  revoked.length = 0;
  inspectVideo.mockReset().mockImplementation(async ({ name }: File) => {
    if (name === 'broken.avi') throw new Error('unreadable');
    return name === 'silent.mp4' ? { ...info, hasAudio: false } : info;
  });
  processBatchVideo.mockReset().mockImplementation(async ({ name }: File) => output(name));
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.push(this.download); });
  URL.createObjectURL = () => 'blob:saved';
  URL.revokeObjectURL = (url) => { revoked.push(url); };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const page = (title: string) => (
  <CurrentEntry value={entryFor(FEATURES.find((feature) => feature.title === title)!)}><VideoBatch wasmReady encodeWav={async () => new ArrayBuffer(0)} /></CurrentEntry>
);
async function open(...names: string[]) {
  const view = render(page('批次處理影片'));
  await act(async () => {
    fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files: names.map((name) => new File(['x'], name, { type: 'video/mp4' })) } });
  });
  await vi.waitFor(() => expect(screen.getByRole('button', { name: /^(開始|繼續)處理/ }).hasAttribute('disabled')).toBe(false));
  return view;
}
const status = () => screen.getByRole('status').textContent;
const press = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const row = (name: string) => within(screen.getByText(name).closest('li')!);
const processed = () => processBatchVideo.mock.calls.map(([file]) => (file as File).name);

it('handles every video in turn and packs the results', async () => {
  await open('a.mov', 'b.mov');
  await press('開始處理（2 部）');
  expect(processed()).toEqual(['a.mov', 'b.mov']);
  expect(status()).toContain('已完成 2 部');
  await press('下載 2 部（ZIP）');
  await vi.waitFor(() => expect(saved).toEqual(['media-craft-videos.zip']));
  fireEvent.click(screen.getByRole('button', { name: '下載 b-craft.mp4' }));
  expect(saved).toEqual(['media-craft-videos.zip', 'b-craft.mp4']);
});

it('goes on after a failure and retries only what failed', async () => {
  processBatchVideo.mockImplementationOnce(async () => { throw new Error('編碼失敗'); });
  await open('a.mov', 'b.mov');
  await press('開始處理（2 部）');
  expect(status()).toContain('已完成 1 部，1 部失敗');
  expect(row('a.mov').getByText('編碼失敗')).toBeTruthy();
  await press('重試（1 部）');
  expect(processed()).toEqual(['a.mov', 'b.mov', 'a.mov']);
  expect(row('a.mov').queryByText('編碼失敗')).toBeNull();
  expect(status()).toContain('已完成 2 部');
});

it('keeps what is finished when cancelled, and goes on with the rest', async () => {
  const abort = vi.fn();
  processBatchVideo.mockImplementationOnce(async ({ name }: File) => output(name)).mockImplementationOnce((_file, _info, _settings, job) => {
    job.registerAbort(abort);
    return new Promise(() => undefined);
  });
  await open('a.mov', 'b.mov', 'c.mov');
  await press('開始處理（3 部）');
  expect(status()).toBe('處理中 33%，第 2／3 部');
  await press('取消');
  expect(abort).toHaveBeenCalled();
  expect(status()).toContain('已取消。已完成 1 部，2 部待處理');
  await press('繼續處理（2 部）');
  expect(processed()).toEqual(['a.mov', 'b.mov', 'b.mov', 'c.mov']);
});

it('marks results made with other settings, and redoes them', async () => {
  await open('a.mov');
  await press('開始處理（1 部）');
  fireEvent.change(screen.getByLabelText('壓到原檔的多少'), { target: { value: '40' } });
  expect(row('a.mov').getByText('設定已改，下載的是先前的結果')).toBeTruthy();
  // 改回來就不用重做。
  fireEvent.change(screen.getByLabelText('壓到原檔的多少'), { target: { value: '60' } });
  expect(screen.queryByText('設定已改，下載的是先前的結果')).toBeNull();
  fireEvent.change(screen.getByLabelText('壓到原檔的多少'), { target: { value: '40' } });
  await press('開始處理（1 部）');
  expect(revoked).toContain('blob:a.mov');
  expect(processBatchVideo.mock.calls[1]![2]).toMatchObject({ targetPercent: 40 });
});

it('says why a file cannot be used and leaves it out', async () => {
  await open('broken.avi', 'silent.mp4', 'a.mov');
  expect(screen.getByRole('alert').textContent).toContain('broken.avi：這個瀏覽器讀不到這部影片');
  fireEvent.click(screen.getByRole('radio', { name: /取出音訊/ }));
  expect(row('silent.mp4').getByText('這部影片沒有聲音')).toBeTruthy();
  await press('開始處理（1 部）');
  expect(processed()).toEqual(['a.mov']);
  expect(status()).toContain('已完成 1 部，1 部無法處理');
});

it('downloads only the new results when some are left over from other settings', async () => {
  await open('silent.mp4', 'a.mov', 'b.mov');
  await press('開始處理（3 部）');
  fireEvent.click(screen.getByRole('radio', { name: /取出音訊/ }));
  await press('開始處理（2 部）');
  expect(screen.getByRole('button', { name: '下載 2 部（ZIP）' })).toBeTruthy();
});

it('evens out the volume without touching the picture, and compresses when that is chosen next', async () => {
  const { rerender } = await open('a.mov');
  rerender(page('影片統一音量'));
  expect(screen.getAllByRole('combobox')[0]!.closest('label')!.textContent).toContain('音量');
  await press('開始處理（1 部）');
  expect(processBatchVideo.mock.calls[0]![2]).toMatchObject({ kind: 'video', compression: 'source', maxWidth: 0, fps: 0, loudness: -14 });
  rerender(page('批次處理影片'));
  await press('開始處理（1 部）');
  expect(processBatchVideo.mock.calls[1]![2]).toMatchObject({ compression: 'percent', targetPercent: 60, loudness: -14 });
});
