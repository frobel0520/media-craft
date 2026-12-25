// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AudioMergeRequest } from '../lib/audio-merge';
import { AudioMerge } from './AudioMerge';

const { findSupportedFormats, inspectAudio, mergeAudio, revoke, pause } = vi.hoisted(() => ({
  findSupportedFormats: vi.fn(), inspectAudio: vi.fn(), mergeAudio: vi.fn(), revoke: vi.fn(), pause: vi.fn(),
}));
vi.mock('../lib/audio-format', async (original) => ({ ...(await original<object>()), findSupportedFormats }));
vi.mock('../lib/audio-merge', () => ({ inspectAudio, mergeAudio }));

const info = { durationSec: 60, sampleRate: 44_100, channels: 2 };
/** 目前在試聽的播放器。 */
let player: { onended: (() => void) | null };
let playable = true;

beforeEach(() => {
  for (const mock of [findSupportedFormats, inspectAudio, mergeAudio, revoke, pause]) mock.mockReset();
  findSupportedFormats.mockResolvedValue(new Set(['wav', 'm4a', 'opus']));
  inspectAudio.mockImplementation(async (file: File) => {
    if (file.name.startsWith('bad')) throw new Error('檔案裡沒有聲音');
    return info;
  });
  mergeAudio.mockResolvedValue(new ArrayBuffer(2048));
  playable = true;
  let count = 0;
  vi.stubGlobal('AudioDecoder', class {});
  vi.stubGlobal('Audio', class {
    onended = null;
    constructor() { player = this; }
    play = () => (playable ? Promise.resolve() : Promise.reject(new Error('NotSupportedError')));
    pause = pause;
  });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${++count}`, revokeObjectURL: revoke }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function add(...names: string[]) {
  const files = names.map((name) => new File(['x'], name, { type: 'audio/mpeg' }));
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } });
  await vi.waitFor(() => expect(screen.queryByText(/正在讀取/)).toBeNull());
}
async function open(...names: string[]) {
  render(<AudioMerge />);
  await act(async () => undefined);
  if (names.length > 0) await add(...names);
}
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const request = () => mergeAudio.mock.lastCall![0] as AudioMergeRequest;

it('needs two recordings, then merges them in the chosen order and offers the download', async () => {
  await open('b.mp3');
  expect(button('合併音訊').disabled).toBe(true);
  expect(screen.getByRole('status').textContent).toBe('請再加入至少一段音訊');
  await add('a.mp3');
  expect(screen.getByText(/^2 段音訊，共 2:00，約 /)).toBeTruthy();
  fireEvent.click(button('依檔名排序'));
  fireEvent.click(button('合併音訊'));
  const link = await screen.findByRole<HTMLAnchorElement>('link', { name: '下載 M4A' });
  expect(link.download).toBe('a-merged.m4a');
  expect(request().clips.map(({ file }) => file.name)).toEqual(['a.mp3', 'b.mp3']);
  expect(request()).toMatchObject({ gapSec: 0, format: 'm4a', bitrate: 128_000, sampleRate: 44_100, channels: 2 });
});

it('drops the finished file when a setting changes, and passes the new settings on', async () => {
  await open('a.mp3', 'b.mp3');
  fireEvent.click(button('合併音訊'));
  await screen.findByRole('link', { name: '下載 M4A' });
  fireEvent.change(screen.getByLabelText('每段之間'), { target: { value: '2' } });
  expect(screen.queryByRole('link', { name: /下載/ })).toBeNull();
  expect(revoke).toHaveBeenCalled();
  expect(screen.getByText(/^2 段音訊，共 2:02，約 /)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('輸出格式'), { target: { value: 'opus' } });
  fireEvent.change(screen.getByLabelText('音質'), { target: { value: '64000' } });
  fireEvent.click(button('合併音訊'));
  await screen.findByRole('link', { name: '下載 Opus' });
  expect(request()).toMatchObject({ gapSec: 2, format: 'opus', bitrate: 64_000, sampleRate: 48_000 });
});

it('falls back to MP3 when the browser cannot write M4A, and stops before a WAV gets too large', async () => {
  findSupportedFormats.mockResolvedValue(new Set(['mp3', 'wav', 'opus']));
  inspectAudio.mockResolvedValue({ ...info, durationSec: 3 * 3600 });
  await open('a.mp3', 'b.mp3');
  expect(screen.getByLabelText<HTMLSelectElement>('輸出格式').value).toBe('mp3');
  fireEvent.change(screen.getByLabelText('輸出格式'), { target: { value: 'wav' } });
  expect(screen.getByRole('alert').textContent).toMatch(/超過 1\.50 GB 的上限。請改用 MP3 或 M4A，或移除幾段音訊。/);
  expect(button('合併音訊').disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('輸出格式'), { target: { value: 'opus' } });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(button('合併音訊').disabled).toBe(false);
});

it('keeps the readable files and explains the others', async () => {
  await open('a.mp3', 'bad.mp3');
  expect(screen.getByRole('alert').textContent).toBe('bad.mp3：檔案裡沒有聲音');
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
});

it('plays one recording at a time and stops when it ends, is removed or cannot be played', async () => {
  await open('a.mp3', 'b.mp3');
  fireEvent.click(button('試聽第 1 段'));
  fireEvent.click(button('試聽第 2 段'));
  expect(pause).toHaveBeenCalledTimes(1);
  expect(screen.getAllByRole('button', { name: /^停止/ })).toHaveLength(1);
  act(() => player.onended!());
  expect(screen.queryByRole('button', { name: /^停止/ })).toBeNull();
  fireEvent.click(button('試聽第 2 段'));
  fireEvent.click(button('移除第 2 段'));
  expect(pause).toHaveBeenCalledTimes(3);
  playable = false;
  await act(async () => fireEvent.click(button('試聽第 1 段')));
  expect(screen.getByRole('alert').textContent).toBe('a.mp3：這個瀏覽器無法試聽，但仍然可以合併');
  expect(button('試聽第 1 段')).toBeTruthy();
});

it('ignores the result of a cancelled merge', async () => {
  const stop = vi.fn();
  let finish: (value: ArrayBuffer | null) => void = () => undefined;
  mergeAudio.mockImplementation(({ registerAbort }: AudioMergeRequest) => {
    registerAbort(stop);
    return new Promise((resolve) => { finish = resolve; });
  });
  await open('a.mp3', 'b.mp3');
  fireEvent.click(button('合併音訊'));
  await vi.waitFor(() => expect(mergeAudio).toHaveBeenCalled());
  fireEvent.click(button('取消'));
  expect(stop).toHaveBeenCalled();
  await act(async () => finish(null));
  expect(screen.getByRole('status').textContent).toBe('已取消');
  expect(screen.queryByRole('link', { name: /下載/ })).toBeNull();
});

it('says so when the browser cannot decode audio', async () => {
  vi.stubGlobal('AudioDecoder', undefined);
  await open();
  expect(screen.getByRole('alert').textContent).toContain('這個瀏覽器無法合併音訊');
});
