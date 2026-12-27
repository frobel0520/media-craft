// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GifPlayer } from '../lib/gif-player';
import type { GifImagesRequest } from '../lib/gif-frames';
import type { GifVideoRequest } from '../lib/gif-video';
import { canWriteWebp } from '../lib/image-encoders';
import type { MovingInfo } from '../lib/moving-image';
import type { GifWorkerRequest, GifWorkerResponse } from '../workers/gif.worker';
import { FEATURES } from '../lib/features';
import GifEditWorkbench from './GifEditWorkbench';
import { CurrentEntry, entryFor } from './ToolPane';

const mocks = vi.hoisted(() => ({ toVideo: vi.fn(), toImages: vi.fn(), openPlayer: vi.fn(), info: { kind: 'gif', plays: 0, width: 400, height: 300, frames: 12, durationMs: 1200, transparent: false } as MovingInfo }));
vi.mock('../lib/gif-video', () => ({ gifToVideo: mocks.toVideo }));
vi.mock('../lib/image-encoders', () => ({ canWriteWebp: vi.fn(async () => true) }));
vi.mock('../lib/gif-frames', () => ({ gifToImages: mocks.toImages }));
vi.mock('../lib/gif-player', async (original) => ({ ...await original<object>(), loadGifPlayer: mocks.openPlayer }));
vi.mock('../lib/video-compress', async (original) => ({ ...await original<object>(), detectFastFormats: async () => new Set(['mp4-h264']) }));

let workers: FakeWorker[] = [];
class FakeWorker {
  onmessage: ((event: MessageEvent<GifWorkerResponse>) => void) | null = null;
  request!: GifWorkerRequest;
  terminated = false;
  constructor() {
    workers.push(this);
  }
  postMessage(request: GifWorkerRequest): void {
    this.request = request;
    if (request.type === 'inspect') queueMicrotask(() => this.reply({ type: 'inspected', info: mocks.info }));
  }
  reply(data: GifWorkerResponse): void {
    this.onmessage?.(new MessageEvent('message', { data }));
  }
  terminate(): void {
    this.terminated = true;
  }
}

beforeEach(() => {
  workers = [];
  mocks.info = { kind: 'gif', plays: 0, width: 400, height: 300, frames: 12, durationMs: 1200, transparent: false };
  mocks.toVideo.mockReset().mockResolvedValue({ blob: new Blob([new Uint8Array(1024)]), width: 400, height: 300, durationMs: 2400 });
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openGif(title?: string, name = 'cat.gif') {
  const feature = FEATURES.find((each) => each.title === title);
  render(<CurrentEntry value={feature && entryFor(feature)}><GifEditWorkbench wasmReady wasmUrl="https://example.com/core.wasm" /></CurrentEntry>);
  const file = Object.assign(new File([new Uint8Array(5000)], name, { type: 'image/gif' }), { arrayBuffer: async () => new ArrayBuffer(5000) });
  await act(async () => void fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } }));
  await screen.findAllByText('400 × 300 · 12 張影格 · 1.2 秒');
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const set = (name: RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const editing = () => workers.find(({ request }) => request?.type === 'edit');

it.each([
  ['裁切 GIF', ['＊裁切畫面', '其他調整'], '先選要留下的比例'],
  ['GIF 變速與倒轉', ['＊播放速度與順序', '其他調整'], '先選播放速度或順序'],
  ['GIF 轉影片', ['其他調整'], '400 × 300 · 12 張影格 · 1.2 秒'],
])('%s only opens its own setting', async (title, expected, status) => {
  await openGif(title);
  const folds = [...document.querySelectorAll<HTMLDetailsElement>('.gif-edit > details')];
  expect(folds.map((each) => `${each.open ? '＊' : ''}${each.querySelector('strong')!.textContent}`)).toEqual(expected);
  expect(document.querySelector('.action-bar')!.textContent).toContain(status);
  if (title === '裁切 GIF') {
    expect(folds[1]!.querySelector('summary')!.textContent).toBe('其他調整旋轉、剪短、文字、格式與尺寸');
    set(/^播放速度/, '2');
    expect(folds[1]!.querySelector('summary')!.textContent).toBe('其他調整已改：播放速度與順序');
  }
});

it('crops, changes the speed and plays backwards in one go', async () => {
  await openGif();
  expect(button('產生 GIF').disabled).toBe(true);
  expect(screen.getByText('先選要怎麼改，例如裁切、剪頭尾或變速')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: '1:1 正方形' }));
  expect(screen.getByText('留下 300 × 300')).toBeTruthy();
  set(/^播放速度/, '2');
  set(/^播放順序/, 'backward');
  await act(async () => void fireEvent.click(button('產生 GIF')));
  await vi.waitFor(() => expect(editing()?.request).toMatchObject({ edit: { area: { x: 50, y: 0, width: 300, height: 300 }, speed: 2, order: 'backward' } }));
  await act(async () => editing()!.reply({ type: 'edited', buffer: new ArrayBuffer(2048), info: { ...mocks.info, width: 300, height: 300, frames: 12, durationMs: 600 } }));
  expect(screen.getByRole('link', { name: '下載 GIF' }).getAttribute('download')).toBe('cat-edited.gif');
  expect(screen.getByText('300 × 300 · 12 張影格 · 0.6 秒')).toBeTruthy();
  set(/^播放速度/, '3');
  expect(screen.queryByRole('link', { name: '下載 GIF' })).toBeNull();
});

it('saves an animated WebP the way it came, or as another kind', async () => {
  mocks.info = { ...mocks.info, kind: 'webp', lossy: true, transparent: true };
  await openGif('剪短 GIF', 'cat.WEBP');
  expect(button('產生 WebP').disabled).toBe(true);
  set(/^播放速度/, '2');
  await act(async () => void fireEvent.click(button('產生 WebP')));
  await vi.waitFor(() => expect(editing()?.request).toMatchObject({ edit: { speed: 2 }, save: { target: 'webp', quality: 'small', resave: false, width: null } }));
  await act(async () => editing()!.reply({ type: 'progress', count: 40 }));
  expect(screen.getByText('處理中 40%')).toBeTruthy();
  await act(async () => editing()!.reply({ type: 'edited', buffer: new ArrayBuffer(2048), info: { ...mocks.info, durationMs: 600 } }));
  expect(screen.getByRole('link', { name: '下載 WebP' }).getAttribute('download')).toBe('cat-edited.WEBP');

  workers = [];
  set(/^播放速度/, '1');
  expect(button('產生 WebP').disabled).toBe(true);
  set(/^存成/, 'gif');
  expect(screen.getByText('GIF 沒有半透明，柔和的邊緣會變得比較明顯')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('寬度（px）'), { target: { value: '200' } });
  expect(screen.getByText('GIF · 200 × 150')).toBeTruthy();
  await act(async () => void fireEvent.click(button('產生 GIF')));
  await vi.waitFor(() => expect(editing()?.request).toMatchObject({ save: { target: 'gif', width: 200 } }));
  await act(async () => editing()!.reply({ type: 'edited', buffer: new ArrayBuffer(2048), info: { ...mocks.info, kind: 'gif' } }));
  expect(screen.getByRole('link', { name: '下載 GIF' }).getAttribute('download')).toBe('cat-edited.gif');
});

it('saves without loss when the browser cannot write a smaller WebP', async () => {
  vi.mocked(canWriteWebp).mockResolvedValue(false);
  mocks.info = { ...mocks.info, kind: 'webp', lossy: true };
  await openGif('裁切 GIF', 'cat.webp');
  expect(screen.getByText('這個瀏覽器只能存成無損的 WebP')).toBeTruthy();
  expect(button('產生 WebP').disabled).toBe(true);
  vi.mocked(canWriteWebp).mockResolvedValue(true);
});

it('refuses what a GIF cannot hold, and pictures that do not move', async () => {
  mocks.info = { ...mocks.info, kind: 'png', width: 4000, height: 3000 };
  render(<GifEditWorkbench wasmReady wasmUrl="https://example.com/core.wasm" />);
  const pick = async (name: string) => act(async () => void fireEvent.change(document.querySelector('input[type=file]')!, {
    target: { files: [Object.assign(new File([new Uint8Array(9)], name), { arrayBuffer: async () => new ArrayBuffer(9) })] },
  }));
  await pick('big.apng');
  await screen.findByRole('button', { name: '產生 APNG' });
  set(/^存成/, 'gif');
  expect(screen.getByRole('alert').textContent).toContain('GIF 放不下');
  expect(button('產生 GIF').disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('寬度（px）'), { target: { value: '800' } });
  expect(button('產生 GIF').disabled).toBe(false);

  mocks.info = { ...mocks.info, frames: 1 };
  await pick('photo.png');
  expect((await screen.findByRole('alert')).textContent).toContain('這張 PNG 不會動');
});

it('turns the picture, and the crop goes along', async () => {
  await openGif();
  fireEvent.click(screen.getByRole('radio', { name: '9:16 直式' }));
  fireEvent.click(button('↻ 右轉 90°'));
  // 直式的範圍放在轉好方向之後的畫面裡。
  expect(screen.getByText('留下 226 × 400')).toBeTruthy();
  fireEvent.click(button('⇄ 水平翻轉'));
  expect(button('⇄ 水平翻轉').getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByText('旋轉 90° · 水平翻轉')).toBeTruthy();
  await act(async () => void fireEvent.click(button('產生 GIF')));
  await vi.waitFor(() => expect(editing()?.request).toMatchObject({
    edit: { area: { x: 0, width: 400, height: 226 }, turn: { rotation: 90, flipH: false, flipV: true } },
  }));
  await act(async () => editing()!.reply({ type: 'edited', buffer: new ArrayBuffer(2048), info: { ...mocks.info, width: 226, height: 400, frames: 12, durationMs: 1200 } }));
  fireEvent.click(button('重設方向'));
  expect(screen.queryByRole('link', { name: '下載 GIF' })).toBeNull();
});

it('turns the whole GIF into a video and asks for a colour only when it is see-through', async () => {
  mocks.info.transparent = true;
  await openGif();
  expect(screen.queryByLabelText('透明處的顏色')).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: /轉成影片/ }));
  set(/^透明處的顏色/, '#112233');
  set(/^重複播放/, '2');
  await act(async () => void fireEvent.click(button('轉成影片')));
  const request = mocks.toVideo.mock.calls[0]![0] as GifVideoRequest;
  expect(request).toMatchObject({ edit: { area: null, speed: 1, order: 'forward' }, formatId: 'mp4-h264', times: 2, background: '#112233' });
  expect((await screen.findByRole('link', { name: '下載 MP4' })).getAttribute('download')).toBe('cat.mp4');
  expect(screen.getByText('400 × 300 · 2.4 秒')).toBeTruthy();
});

it('stops when cancelled and explains a failure', async () => {
  await openGif();
  fireEvent.click(screen.getByRole('radio', { name: /轉成影片/ }));
  let signal!: AbortSignal;
  mocks.toVideo.mockImplementationOnce((_request, given: AbortSignal) => {
    signal = given;
    return new Promise(() => undefined);
  });
  await act(async () => void fireEvent.click(button('轉成影片')));
  await vi.waitFor(() => expect(signal).toBeTruthy());
  fireEvent.click(button('取消'));
  expect(signal.aborted).toBe(true);
  mocks.toVideo.mockRejectedValueOnce(new Error('EncodingError'));
  await act(async () => void fireEvent.click(button('轉成影片')));
  expect((await screen.findByRole('alert')).textContent).toContain('無法轉成影片');
});

it('saves the chosen frames as pictures', async () => {
  mocks.info.transparent = true;
  mocks.toImages.mockReset().mockImplementation(async ({ type }: GifImagesRequest) =>
    [1, 2, 3].map((number) => ({ file: new File([new Uint8Array(1024)], `cat-${number}.png`, { type }), ms: 100 })));
  const saved: string[] = [];
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function save(this: HTMLAnchorElement) { saved.push(this.download); });
  await openGif();
  fireEvent.click(screen.getByRole('radio', { name: /^拆成圖片/ }));
  expect(screen.queryByLabelText(/^播放速度/)).toBeNull();
  expect(screen.queryByText('透明處的顏色')).toBeNull();
  await act(async () => void fireEvent.click(button('拆成圖片')));
  expect(mocks.toImages.mock.calls[0]![0]).toMatchObject({ baseName: 'cat', type: 'image/png', edit: { area: null, layers: [] } });
  expect(screen.getByText('完成 3 張。已選 3 張，合計 3.0 KB')).toBeTruthy();
  await act(async () => void fireEvent.click(button('下載 3 張（ZIP）')));
  await vi.waitFor(() => expect(saved).toEqual(['cat-images.zip']));
  fireEvent.click(button('取消全選'));
  expect(button('下載圖片').disabled).toBe(true);
  fireEvent.click(screen.getByLabelText('第 2 格'));
  fireEvent.click(button('下載圖片'));
  expect(saved.at(-1)).toBe('cat-2.png');
  set(/^圖片格式/, 'image/jpeg');
  expect(screen.getByText('透明處的顏色')).toBeTruthy();
  expect(screen.queryByText('已選 1／3 張')).toBeNull();
  click.mockRestore();
});

describe('逐格預覽', () => {
  let player: GifPlayer;
  beforeEach(() => {
    player = new GifPlayer(Array.from({ length: 12 }, (_, index) => ({
      picture: Object.assign(document.createElement('canvas'), { width: 400, height: 300, close: vi.fn() }) as unknown as ImageBitmap,
      startSec: index / 10, endSec: (index + 1) / 10,
    })));
    mocks.openPlayer.mockReset().mockResolvedValue(player);
    vi.stubGlobal('OffscreenCanvas', class { getContext = () => new Proxy({}, { get: () => () => undefined, set: () => true }); });
  });
  const unfold = async (name: string) => {
    const fold = screen.getByText(name, { selector: 'summary strong' }).closest('details')!;
    fold.open = true;
    await act(async () => void fireEvent(fold, new Event('toggle')));
  };

  it('covers the chosen frames and moves the box from the frame on screen', async () => {
    await openGif();
    expect(mocks.openPlayer).not.toHaveBeenCalled();
    await unfold('打碼');
    expect(player.paused).toBe(false);
    fireEvent.click(button('加入方框'));
    expect(player.paused).toBe(true);
    expect(button('產生 GIF').disabled).toBe(false);
    act(() => player.show(4));
    fireEvent.click(button('從目前畫面起換位置'));
    fireEvent.keyDown(screen.getByRole('group', { name: /^第 2 處/ }), { key: 'ArrowRight', shiftKey: true });
    act(() => player.show(6));
    fireEvent.click(button('遮到目前畫面'));
    expect(button('第 2 處（0.40 秒 – 0.70 秒）')).toBeTruthy();
    await act(async () => void fireEvent.click(button('產生 GIF')));
    await vi.waitFor(() => expect(editing()).toBeTruthy());
    const { edit } = editing()!.request as Extract<GifWorkerRequest, { type: 'edit' }>;
    expect(edit.layers.map(({ area, first, end }) => [area.x, first, end])).toEqual([[155, 0, 4], [195, 4, 7]]);
    await act(async () => editing()!.reply({ type: 'edited', buffer: new ArrayBuffer(2048), info: { ...mocks.info, width: 400, height: 300, frames: 12, durationMs: 1200 } }));
    expect(screen.getByRole('link', { name: '下載 GIF' })).toBeTruthy();
    // 改過方框之後，先前的結果就不算數。
    fireEvent.click(button('刪除方框'));
    expect(screen.queryByRole('link', { name: '下載 GIF' })).toBeNull();
  });

  it('keeps only the chosen frames, and plays only those', async () => {
    await openGif();
    await unfold('剪頭尾');
    act(() => player.show(3));
    fireEvent.click(button('從目前這格開始'));
    expect(screen.getByText('留下 9 格，0.90 秒')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('到第幾格為止'), { target: { value: '8' } });
    expect(player.index).toBe(7);
    expect(screen.getByText('留下第 4–8 格')).toBeTruthy();
    // 方向鍵一次一格，兩端至少留一格。
    fireEvent.keyDown(screen.getByRole('slider', { name: '開始位置' }), { key: 'ArrowRight' });
    expect(screen.getByRole('slider', { name: '開始位置' }).getAttribute('aria-valuetext')).toBe('第 5 格');
    fireEvent.keyDown(screen.getByRole('slider', { name: '開始位置' }), { key: 'ArrowRight', shiftKey: true });
    expect(screen.getByText('留下第 8–8 格')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('從第幾格開始'), { target: { value: '5' } });
    expect(player.range).toEqual({ first: 4, end: 8 });
    await act(async () => void fireEvent.click(button('產生 GIF')));
    await vi.waitFor(() => expect(editing()?.request).toMatchObject({ edit: { frames: { first: 4, end: 8 } } }));
    await act(async () => editing()!.reply({ type: 'edited', buffer: new ArrayBuffer(2048), info: { ...mocks.info, width: 400, height: 300, frames: 4, durationMs: 400 } }));
    fireEvent.click(button('保留全部'));
    expect(screen.queryByRole('link', { name: '下載 GIF' })).toBeNull();
    expect(button('產生 GIF').disabled).toBe(true);
  });

  it('says when the text only appears in frames that are cut away', async () => {
    await openGif();
    await unfold('剪頭尾');
    fireEvent.change(screen.getByLabelText('從第幾格開始'), { target: { value: '7' } });
    await unfold('文字或商標');
    fireEvent.click(screen.getByRole('radio', { name: '文字' }));
    fireEvent.change(screen.getAllByLabelText('文字').at(-1)!, { target: { value: '早安' } });
    set(/^出現時間/, 'part');
    expect(screen.getByText('「早安」，0.60 秒 – 1.20 秒')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('出現秒數'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('消失秒數'), { target: { value: '0.5' } });
    expect(screen.getByText('這段時間已經在「剪頭尾」剪掉，不會出現。')).toBeTruthy();
  });

  it('asks for the text first, and starts over with another GIF', async () => {
    await openGif();
    await unfold('文字或商標');
    fireEvent.click(screen.getByRole('radio', { name: '文字' }));
    expect(screen.getByText('請輸入要加的文字，或選「不加」')).toBeTruthy();
    expect(button('產生 GIF').disabled).toBe(true);
    fireEvent.change(screen.getAllByLabelText('文字').at(-1)!, { target: { value: '早安' } });
    expect(button('產生 GIF').disabled).toBe(false);
    set(/^出現時間/, 'part');
    expect(screen.getByText('「早安」，0.00 秒 – 1.20 秒')).toBeTruthy();
    const { close } = player.frames[0]!.picture;
    await act(async () => void fireEvent.change(document.querySelector('input[type=file]')!, {
      target: { files: [Object.assign(new File([new Uint8Array(9)], 'dog.gif', { type: 'image/gif' }), { arrayBuffer: async () => new ArrayBuffer(9) })] },
    }));
    expect(close).toHaveBeenCalled();
    expect(await screen.findByText('「早安」，整張動圖')).toBeTruthy();
    // 文字還在，所以要再讀一次每一格，不然輸出會沒有字。
    expect(mocks.openPlayer).toHaveBeenCalledTimes(2);
    expect(button('產生 GIF').disabled).toBe(false);
  });

  it('puts sentences on the frames where they are said', async () => {
    await openGif();
    await unfold('字幕');
    act(() => player.show(2));
    fireEvent.click(button('在目前畫面加一句'));
    expect(button('產生 GIF').disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('第 1／1 句的文字'), { target: { value: '早安' } });
    expect(screen.getByText('1 句')).toBeTruthy();
    expect(button('產生 GIF').disabled).toBe(false);
    act(() => player.show(6));
    fireEvent.click(button('到目前畫面消失'));
    expect([screen.getByLabelText<HTMLInputElement>('出現秒數').value, screen.getByLabelText<HTMLInputElement>('消失秒數').value]).toEqual(['0.2', '0.6']);
  });

  it('explains when the frames cannot be read', async () => {
    mocks.openPlayer.mockRejectedValue(new Error('GIF 太大或格式特殊，瀏覽器無法處理'));
    await openGif();
    await unfold('打碼');
    expect((await screen.findAllByRole('alert'))[0]!.textContent).toBe('GIF 太大或格式特殊，瀏覽器無法處理');
  });
});
