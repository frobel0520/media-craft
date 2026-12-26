// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AudioMixRequest } from '../lib/audio-mix';
import AudioMix from './AudioMix';

const mocks = vi.hoisted(() => ({ hear: vi.fn(), mix: vi.fn(), inspect: vi.fn(), decode: vi.fn(), save: vi.fn(), play: vi.fn(), change: vi.fn() }));
const heard = { loudness: -20, powers: new Array<number>(3000).fill(0.01), peaks: new Array<number>(3000).fill(0.5) };
vi.mock('../lib/audio-mix', () => ({ hearVoice: mocks.hear, hearMusic: () => heard, mixAudio: mocks.mix }));
vi.mock('../lib/audio-merge', () => ({ inspectAudio: mocks.inspect }));
vi.mock('../lib/music-track', async (original) => ({ ...await original<object>(), decodeMusic: mocks.decode }));
vi.mock('../lib/save-file', () => ({ saveFile: mocks.save }));
vi.mock('../lib/mix-player', async (original) => ({ ...await original<object>(), MixPlayer: class { play = mocks.play; change = mocks.change; close = () => undefined; } }));

beforeEach(() => {
  vi.stubGlobal('AudioDecoder', class {});
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }));
  mocks.hear.mockReset().mockResolvedValue(heard);
  mocks.mix.mockReset().mockResolvedValue(new ArrayBuffer(2048));
  mocks.inspect.mockReset().mockResolvedValue({ durationSec: 60, sampleRate: 44_100, channels: 1 });
  mocks.decode.mockReset().mockResolvedValue({ duration: 30, length: 30 * 48_000, numberOfChannels: 2, sampleRate: 48_000 });
  for (const mock of [mocks.save, mocks.play, mocks.change]) mock.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sound = (name: string) => [new File(['x'], name, { type: 'audio/mpeg' })];
const show = () => act(async () => void render(<AudioMix />));
const addVoice = () => act(async () => void fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: sound('talk.mp3') } }));
const addMusic = () => act(async () => void fireEvent.change(screen.getByLabelText('配樂檔案'), { target: { files: sound('song.mp3') } }));
const click = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
const pick = (label: string | RegExp, value: string) => act(async () => void fireEvent.change(screen.getByLabelText(label), { target: { value } }));
const request = () => mocks.mix.mock.calls.at(-1)![0] as AudioMixRequest;

it('asks for the music first, then downloads the mix in one click', async () => {
  await show();
  await addVoice();
  expect(screen.getByText('請選取音樂')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^下載/ })).toBeNull();

  await addMusic();
  expect(screen.getByText(/^1:06，約/)).toBeTruthy();
  await click('下載 MP3');
  expect(request()).toMatchObject({ leadSec: 3, tailSec: 3, format: 'mp3', loudness: null, denoise: null, music: { startSec: 0, loop: true } });
  // 前後各 3 秒，加上 60 秒的錄音。
  expect(request().music.levels.length).toBe(66 * 50 + 1);
  expect((mocks.save.mock.calls[0]![0] as File).name).toBe('talk-music.mp3');
  expect(screen.getByText(/^完成/)).toBeTruthy();

  // 改了設定，就不再說已經完成。
  await pick('說話前先放音樂', '0');
  expect(screen.getByText(/^1:03，約/)).toBeTruthy();
});

it('changes the music while it is playing', async () => {
  await show();
  await addVoice();
  await addMusic();
  await pick('試聽位置', '12');
  await click('試聽');
  expect(mocks.play).toHaveBeenCalledWith(12);
  const before = mocks.change.mock.calls.length;
  await pick(/^音樂音量/, '80');
  await pick('說話時，音樂', 'none');
  expect(mocks.change.mock.calls.length).toBe(before + 2);
  const [first, second] = mocks.change.mock.calls.slice(-2).map(([next]) => (next as { levels: Float32Array }).levels[1500]!);
  expect(first).toBeCloseTo(0.8 * 10 ** (-12 / 20), 2);
  expect(second).toBeCloseTo(0.8, 2);
  await click('暫停');
  expect(screen.getByRole('button', { name: '試聽' })).toBeTruthy();
});

it('explains problems, and can be cancelled', async () => {
  await show();
  mocks.inspect.mockRejectedValueOnce(new Error('檔案裡沒有聲音'));
  await addVoice();
  expect(screen.getByRole('alert').textContent).toBe('talk.mp3：檔案裡沒有聲音');
  mocks.inspect.mockResolvedValueOnce({ durationSec: 4 * 3600, sampleRate: 44_100, channels: 1 });
  await addVoice();
  expect(screen.getByRole('alert').textContent).toContain('最長 3 小時');

  await addVoice();
  await addMusic();
  const stop = vi.fn();
  mocks.mix.mockImplementationOnce(({ registerAbort }: AudioMixRequest) => {
    registerAbort(stop);
    return new Promise(() => undefined);
  });
  await click('下載 MP3');
  await click('取消');
  expect(stop).toHaveBeenCalled();
  expect(screen.getByText('已取消')).toBeTruthy();
  expect(mocks.save).not.toHaveBeenCalled();
});
