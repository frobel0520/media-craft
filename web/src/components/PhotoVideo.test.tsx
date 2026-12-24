// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SlideshowRequest } from '../lib/slideshow-render';
import PhotoVideo from './PhotoVideo';

const mocks = vi.hoisted(() => ({ build: vi.fn(), decodeMusic: vi.fn(), formats: new Set(['mp4-h264']) }));
vi.mock('../lib/slideshow-render', () => ({ buildSlideshow: mocks.build }));
vi.mock('./SlidePreview', () => ({ SlidePreview: () => <p>預覽</p> }));
vi.mock('../lib/music-track', async (original) => ({ ...await original<object>(), decodeMusic: mocks.decodeMusic }));
vi.mock('../lib/video-compress', async (original) => ({ ...await original<object>(), detectFastFormats: async () => mocks.formats }));

const done = { url: 'blob:out', fileName: 'a-slideshow.mp4', byteLength: 2048, mimeType: 'video/mp4', durationMs: 1, outputWidth: 1920, outputHeight: 1080 };
let photo = { width: 400, height: 300 };

beforeEach(async () => {
  photo = { width: 400, height: 300 };
  mocks.build.mockReset().mockResolvedValue(done);
  vi.stubGlobal('AudioEncoder', class {});
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('createImageBitmap', async () => ({ ...photo, close: () => undefined }));
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }));
  await act(async () => void render(<PhotoVideo />));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const add = (...names: string[]) => act(async () => void fireEvent.change(document.querySelector('input[type=file]')!, {
  target: { files: names.map((name) => new File(['x'], name, { type: 'image/jpeg' })) },
}));
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const set = (name: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const build = () => act(async () => void fireEvent.click(button('產生影片')));
const request = () => mocks.build.mock.calls.at(-1)![0] as SlideshowRequest;

it('sends the photos in order with their own times and the chosen look', async () => {
  await add('2.jpg', '1.jpg');
  fireEvent.click(button('依檔名排序'));
  set('每張停留（秒）', '2');
  set(/第 2 張停留秒數/, '4.5');
  set('比例不同的照片', 'color');
  set('周圍的顏色', '#ff0000');
  set('換下一張時', 'cut');
  fireEvent.click(screen.getByLabelText('照片慢慢放大或縮小'));
  await build();
  expect(request().slides.map(({ file, seconds }) => [file.name, seconds])).toEqual([['1.jpg', 2], ['2.jpg', 4.5]]);
  expect(request()).toMatchObject({ look: { fit: 'color', color: '#ff0000', zoom: true, fadeSec: 0 }, width: 1920, height: 1080, formatId: 'mp4-h264', music: null });
  expect(screen.getByRole('link', { name: '下載 MP4' }).getAttribute('download')).toBe('a-slideshow.mp4');
  expect(screen.queryByText('預覽')).toBeNull();

  set('每張停留（秒）', '3');
  expect(screen.queryByRole('link', { name: '下載 MP4' })).toBeNull();
  expect(screen.getByText('預覽')).toBeTruthy();
});

it('follows the direction of the first photo until a size is chosen', async () => {
  photo = { width: 300, height: 400 };
  await add('a.jpg');
  const size = () => screen.getByLabelText<HTMLSelectElement>('影片尺寸').value;
  expect(size()).toBe('portrait');
  set('影片尺寸', 'square');
  fireEvent.click(button('清空'));
  await add('b.jpg');
  expect(size()).toBe('square');
});

it('fits the photos to a song and forgets the old result', async () => {
  await add('a.jpg', 'b.jpg', 'c.jpg', 'd.jpg');
  set(/第 1 張停留秒數/, '9');
  await build();
  mocks.decodeMusic.mockResolvedValue({ duration: 30, length: 1_440_000, numberOfChannels: 2 });
  await act(async () => void fireEvent.change(screen.getByLabelText('配樂檔案'), { target: { files: [new File(['x'], 'song.mp3', { type: 'audio/mpeg' })] } }));
  expect(screen.queryByRole('link', { name: '下載 MP4' })).toBeNull();
  const fold = screen.getByText('配樂').closest('details')!;
  expect(fold.querySelector('summary')!.textContent).toBe('配樂song.mp3，音量 100%');
  expect(within(fold).queryByText(/原本的聲音/)).toBeNull();
  fireEvent.click(button('讓照片剛好放完音樂'));
  expect(screen.getByText('每張改成 7.5 秒')).toBeTruthy();
  await build();
  expect(request().slides.map(({ seconds }) => seconds)).toEqual([7.5, 7.5, 7.5, 7.5]);
  expect(request().music).toMatchObject({ volume: 1, originalVolume: 0 });
});

it('stops when cancelled and explains a failure', async () => {
  await add('a.jpg');
  const stop = vi.fn();
  mocks.build.mockImplementationOnce((job: SlideshowRequest) => {
    job.registerAbort(stop);
    return new Promise(() => undefined);
  });
  await build();
  fireEvent.click(button('取消'));
  expect(stop).toHaveBeenCalled();
  expect(screen.getByText('已取消')).toBeTruthy();
  mocks.build.mockRejectedValueOnce(new Error('a.jpg：無法讀取這張圖片。'));
  await build();
  expect(screen.getByRole('alert').textContent).toContain('a.jpg：無法讀取這張圖片');
});
