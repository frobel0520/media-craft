// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AudioMergeRequest } from '../lib/audio-merge';
import { FEATURES } from '../lib/features';
import AudioBatch from './AudioBatch';
import { CurrentEntry, entryFor, type ToolEntry } from './ToolPane';

const { findSupportedFormats, inspectAudio, mergeAudio } = vi.hoisted(() => ({ findSupportedFormats: vi.fn(), inspectAudio: vi.fn(), mergeAudio: vi.fn() }));
vi.mock('../lib/audio-format', async (original) => ({ ...(await original<object>()), findSupportedFormats }));
vi.mock('../lib/audio-merge', () => ({ inspectAudio, mergeAudio }));
const saved: string[] = [];

beforeEach(() => {
  saved.length = 0;
  findSupportedFormats.mockReset().mockResolvedValue(new Set(['mp3', 'wav', 'm4a', 'opus']));
  inspectAudio.mockReset().mockImplementation(async ({ name }: File) => {
    if (name === 'bad.mp3') throw new Error('檔案裡沒有聲音');
    return { durationSec: name === 'day.mp3' ? 36_000 : 60, sampleRate: 44_100, channels: 1 };
  });
  mergeAudio.mockReset().mockImplementation(async () => new ArrayBuffer(4));
  vi.stubGlobal('AudioDecoder', class {});
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.push(this.download); });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: vi.fn() }));
});
afterEach(() => {
  entry = undefined;
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

let entry: ToolEntry | undefined;
async function open(...names: string[]) {
  render(<CurrentEntry value={entry}><AudioBatch /></CurrentEntry>);
  await act(async () => fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: names.map((name) => Object.defineProperty(new File(['x'], name, { type: 'audio/mpeg' }), 'size', { value: 960_000 })) } }));
  await vi.waitFor(() => expect(screen.queryByText(/正在讀取/)).toBeNull());
}
const start = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: /^(開始|繼續)處理/ })); });
const requests = () => mergeAudio.mock.calls.map(([request]) => request as AudioMergeRequest);

it('converts each recording on its own and packs the results', async () => {
  await open('a.mp3', 'b.flac', 'bad.mp3');
  expect(screen.getByRole('alert').textContent).toBe('bad.mp3：檔案裡沒有聲音');
  await start();
  expect(requests().map(({ clips }) => clips.map(({ file }) => file.name))).toEqual([['a.mp3'], ['b.flac']]);
  expect(requests()[0]).toMatchObject({ format: 'm4a', bitrate: 128_000, sampleRate: 44_100, channels: 1, gapSec: 0, keepTags: true });
  expect(requests()[1]!.bitrate).toBe(192_000);
  fireEvent.click(screen.getByRole('button', { name: '下載 b.m4a' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下載 2 段（ZIP）' })); });
  await vi.waitFor(() => expect(saved).toEqual(['b.m4a', 'media-craft-audio.zip']));
});

it('redoes the files only when a setting that matters has changed', async () => {
  await open('a.mp3');
  fireEvent.click(screen.getByLabelText('保留歌名、演出者、專輯與封面'));
  await start();
  expect(requests()[0]!.keepTags).toBe(false);
  fireEvent.click(screen.getByLabelText('保留歌名、演出者、專輯與封面'));
  expect(screen.getByText('設定已改，下載的是先前的結果')).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/輸出格式/), { target: { value: 'wav' } });
  expect(screen.queryByLabelText('保留歌名、演出者、專輯與封面')).toBeNull();
  await start();
  expect(requests()[1]!.format).toBe('wav');
});

it('leaves out a recording that would be too large as WAV', async () => {
  await open('day.mp3', 'a.mp3');
  fireEvent.change(screen.getByLabelText(/輸出格式/), { target: { value: 'wav' } });
  expect(screen.getByText(/瀏覽器放不下，請改用 MP3 或 M4A/)).toBeTruthy();
  expect(screen.getByRole('button', { name: '開始處理（1 段）' })).toBeTruthy();
});

it('brings every recording to the same loudness when asked', async () => {
  await open('a.mp3', 'b.mp3');
  await start();
  expect(requests()[0]!.loudness).toBeNull();
  fireEvent.change(screen.getByLabelText(/^音量/), { target: { value: '-16' } });
  expect(screen.getByText('適合錄音、訪談、Podcast。每一段會一樣大聲，太大聲的瞬間會自動壓低。')).toBeTruthy();
  expect(screen.getAllByText('設定已改，下載的是先前的結果')).toHaveLength(2);
  await start();
  expect(requests().slice(2).map(({ loudness }) => loudness)).toEqual([-16, -16]);
  fireEvent.change(screen.getByLabelText(/^去除雜音/), { target: { value: 'light' } });
  await start();
  expect(requests().slice(4).map(({ denoise }) => denoise)).toEqual(['light', 'light']);
});

it('is ready to go when the feature is evening out the volume', async () => {
  entry = entryFor(FEATURES.find(({ title }) => title === '統一音量')!);
  await open('a.mp3');
  expect(screen.getAllByRole('combobox')[0]!.closest('label')!.textContent).toContain('音量');
  await start();
  expect(requests()[0]!.loudness).toBe(-16);
});

it('starts with MP3 for the matching feature, as good as each recording', async () => {
  entry = entryFor(FEATURES.find(({ title }) => title === '音訊轉 MP3')!);
  await open('memo.m4a', 'song.mp3');
  expect(screen.getByLabelText<HTMLSelectElement>(/輸出格式/).value).toBe('mp3');
  expect(screen.getByLabelText<HTMLSelectElement>('音質').selectedOptions[0]!.textContent).toBe('自動（依每段原本的音質）');
  await start();
  expect(requests().map(({ format, bitrate }) => [format, bitrate])).toEqual([['mp3', 192_000], ['mp3', 128_000]]);
});
