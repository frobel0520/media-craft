// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AudioVideoLook } from '../lib/audio-video-draw';
import { FEATURES } from '../lib/features';
import AudioVideo from './AudioVideo';
import { ToolPane } from './ToolPane';

const mocks = vi.hoisted(() => ({ build: vi.fn(), inspect: vi.fn(), measure: vi.fn(), song: vi.fn(), formats: new Set(['mp4-h264']) }));
vi.mock('../lib/audio-video', () => ({ buildAudioVideo: mocks.build, inspectSound: mocks.inspect, measureBars: mocks.measure }));
vi.mock('../lib/audio-video-draw', () => ({ AudioVideoPainter: class { prepare = async () => undefined; draw = () => undefined; } }));
vi.mock('../lib/song-tags', async (original) => ({ ...await original<object>(), readSong: mocks.song }));
vi.mock('../lib/video-compress', async (original) => ({ ...await original<object>(), detectFastFormats: async () => mocks.formats }));

const done = { blob: new Blob(['x'], { type: 'video/mp4' }), url: 'blob:out', fileName: 'talk.mp4', byteLength: 2048, mimeType: 'video/mp4', durationMs: 1, outputWidth: 1920, outputHeight: 1080 };
const levels = { levels: new Uint8Array(48), frames: 1 };

beforeEach(() => {
  mocks.formats = new Set(['mp4-h264']);
  mocks.build.mockReset().mockResolvedValue(done);
  mocks.inspect.mockReset().mockResolvedValue({ durationSec: 90, sampleRate: 44_100, channels: 2 });
  mocks.measure.mockReset().mockResolvedValue(levels);
  mocks.song.mockReset().mockResolvedValue({ texts: { title: '', artist: '' }, cover: null });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }));
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = (slug = 'audio-to-video') => act(async () => void render(
  <ToolPane active entry={{ feature: FEATURES.find((feature) => feature.slug === slug)! } as never}><AudioVideo /></ToolPane>,
));
const add = (name = 'talk.mp3') => act(async () => void fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], name, { type: 'audio/mpeg' })] } }));
const addPicture = (name: string, type = 'image/png') => act(async () => void fireEvent.change(screen.getByLabelText('圖片檔案'), { target: { files: [new File(['x'], name, { type })] } }));
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const text = () => screen.getByLabelText<HTMLTextAreaElement>(/畫面上的字/);
const bars = () => screen.getByLabelText<HTMLInputElement>(/跟著聲音跳動的長條/);
const click = (element: HTMLElement) => act(async () => void fireEvent.click(element));
const request = () => mocks.build.mock.calls.at(-1)![0] as { look: AudioVideoLook; width: number; height: number; formatId: string };

it('puts the song title on a plain background when there is no picture', async () => {
  mocks.song.mockResolvedValue({ texts: { title: '海邊', artist: '範例樂團' }, cover: null });
  await show();
  await add();
  expect(text().value).toBe('海邊\n範例樂團');
  expect(screen.getByText('影片長度 1:30')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('影片尺寸'), { target: { value: 'square' } });
  await click(button('產生影片'));
  expect(request()).toMatchObject({ look: { picture: null, text: '海邊\n範例樂團', bars: null }, width: 1080, height: 1080, formatId: 'mp4-h264' });
  expect(screen.getByRole('link', { name: '下載 MP4' }).getAttribute('download')).toBe('talk.mp4');

  // 改了設定，舊的結果就不能再下載。
  fireEvent.change(text(), { target: { value: '新的字' } });
  expect(screen.queryByRole('link', { name: '下載 MP4' })).toBeNull();
});

it('uses the cover of the song, and drops it again for a song without one', async () => {
  mocks.song.mockResolvedValue({ texts: { title: '海邊', artist: '' }, cover: { mimeType: 'image/jpeg', data: new Uint8Array(3) } });
  await show();
  await add();
  expect(text().value).toBe('');
  await click(button('產生影片'));
  expect(request().look.picture?.type).toBe('image/jpeg');

  mocks.song.mockResolvedValue({ texts: { title: '山上', artist: '' }, cover: null });
  await add('b.mp3');
  expect(text().value).toBe('山上');
  await click(button('產生影片'));
  expect(request().look.picture).toBeNull();
});

it('keeps a picture and text the user chose', async () => {
  await show();
  await add();
  await addPicture('mine.png');
  expect(text().value).toBe('');
  fireEvent.change(text(), { target: { value: '第 12 集' } });
  mocks.song.mockResolvedValue({ texts: { title: '山上', artist: '' }, cover: { mimeType: 'image/jpeg', data: new Uint8Array(3) } });
  await addPicture('notes.txt', 'text/plain');
  expect(screen.getByRole('alert').textContent).toContain('JPEG、PNG、WebP');
  await click(button('產生影片'));
  expect(request().look).toMatchObject({ text: '第 12 集', picture: { name: 'mine.png' } });
  await click(button('移除'));
  expect(text().value).toBe('第 12 集');
});

it('listens to the sound once before the bars can move', async () => {
  await show();
  await add();
  await click(bars());
  await click(button('產生影片'));
  expect(request().look.bars).toBe(levels);
  await click(bars());
  await click(bars());
  expect(mocks.measure).toHaveBeenCalledTimes(1);
});

it('has the bars ready for the audiogram feature, but not for long recordings', async () => {
  await show('audiogram');
  await add();
  expect(bars().checked).toBe(true);
  expect(mocks.measure).toHaveBeenCalledTimes(1);

  mocks.inspect.mockResolvedValue({ durationSec: 40 * 60, sampleRate: 44_100, channels: 2 });
  await add('long.mp3');
  expect(bars().checked).toBe(false);
  expect(bars().disabled).toBe(true);
  expect(screen.getByText('超過 30 分鐘的聲音不能加長條。')).toBeTruthy();
});

it('turns the bars off when listening is cancelled or fails', async () => {
  let stop: AbortSignal | undefined;
  mocks.measure.mockImplementation((_file, _info, _progress, signal: AbortSignal) => {
    stop = signal;
    return new Promise(() => undefined);
  });
  await show();
  await add();
  await click(bars());
  await click(button('取消'));
  expect(stop?.aborted).toBe(true);
  expect(bars().checked).toBe(false);
  expect(screen.getByText('已取消')).toBeTruthy();

  mocks.measure.mockRejectedValue(new Error('聲音損壞'));
  await click(bars());
  expect(bars().checked).toBe(false);
  expect(screen.getByRole('alert').textContent).toContain('聲音損壞');
});

it('says what is wrong with a file it cannot use', async () => {
  mocks.inspect.mockRejectedValue(new Error('檔案裡沒有聲音'));
  await show();
  await add('silent.mp3');
  expect(screen.getByRole('alert').textContent).toBe('silent.mp3：檔案裡沒有聲音');
  mocks.inspect.mockResolvedValue({ durationSec: 4 * 3600, sampleRate: 44_100, channels: 2 });
  await add('long.mp3');
  expect(screen.getByRole('alert').textContent).toContain('最長 3 小時');
});

it('explains when the browser cannot make videos', async () => {
  mocks.formats = new Set();
  await show();
  expect(screen.getByRole('alert').textContent).toContain('無法製作影片');
});
