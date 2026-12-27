// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { VideoInfo } from '../lib/video-problem';
import type { Shot, ShotsRequest } from '../lib/video-shots';
import type { SheetPlan } from '../lib/video-shots-plan';
import { ToolPane } from './ToolPane';
import VideoShots from './VideoShots';

const { inspectVideo, takeShots, drawSheet, zipBlobs } = vi.hoisted(() => ({ inspectVideo: vi.fn(), takeShots: vi.fn(), drawSheet: vi.fn(), zipBlobs: vi.fn() }));
vi.mock('../lib/video-fast', () => ({ inspectVideo }));
vi.mock('../lib/video-shots', () => ({ takeShots, drawSheet }));
vi.mock('../lib/zip-blob', () => ({ zipBlobs }));
vi.mock('../lib/video-merge', () => ({ videoThumbnail: vi.fn(), drawFilmstrip: vi.fn() }));

const info: VideoInfo = { codec: 'avc', decodable: true, hasAudio: true, audioDecodable: true, width: 1920, height: 1080, durationSec: 60 };
let saved: string[] = [];
const shot = (sec: number): Shot => ({ sec, file: new File(['picture'], `talk-${sec}.jpg`, { type: 'image/jpeg' }) });

beforeEach(() => {
  saved = [];
  inspectVideo.mockReset().mockResolvedValue(info);
  takeShots.mockReset().mockImplementation(async ({ times, skipSame, onProgress }: ShotsRequest) => {
    onProgress(times.length);
    return times.filter((_, index) => !skipSame || index % 2 === 0).map(shot);
  });
  drawSheet.mockReset().mockResolvedValue(undefined);
  zipBlobs.mockReset().mockResolvedValue(new Blob(['zip'], { type: 'application/zip' }));
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:any', revokeObjectURL: vi.fn() }));
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download); });
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, type) => done(new Blob(['sheet'], { type })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const status = () => document.querySelector('.action-bar [role=status]')?.textContent ?? '';
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const click = (name: string | RegExp) => act(async () => { fireEvent.click(button(name)); });
const choose = (name: RegExp) => act(async () => { fireEvent.click(screen.getByRole('radio', { name })); });
const set = (label: string, value: string) => act(async () => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); });
const request = () => takeShots.mock.lastCall![0] as ShotsRequest;
async function open() {
  render(<ToolPane active><VideoShots /></ToolPane>);
  await act(async () => { fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'talk.mp4', { type: 'video/mp4' })] } }); });
}

it('takes a picture every few seconds and packs the chosen ones', async () => {
  await open();
  expect(status()).toBe('會截 12 張');
  await click('開始截圖');
  expect(request()).toMatchObject({ baseName: 'talk', size: { width: 1920, height: 1080 }, type: 'image/jpeg', skipSame: false });
  expect(request().times.slice(0, 3)).toEqual([0, 5, 10]);
  expect(status()).toContain('截了 12 張。已選 12 張');
  fireEvent.click(screen.getByRole('checkbox', { name: '第 2 張' }));
  await click('下載 ZIP（11 張）');
  expect(zipBlobs.mock.lastCall![0].map(({ name }: { name: string }) => name).slice(0, 2)).toEqual(['talk-0.jpg', 'talk-10.jpg']);
  expect(saved).toEqual(['talk-shots.zip']);
  await click('全選');
  await click('取消全選');
  expect(status()).toContain('請勾選要留下的');
  fireEvent.click(screen.getByRole('checkbox', { name: '第 3 張' }));
  await click('下載 JPEG');
  expect(saved.at(-1)).toBe('talk-10.jpg');
});

it('spreads a fixed number, skips repeats and starts over when a setting changes', async () => {
  await open();
  await choose(/總共幾張/);
  await set('張數', '4');
  fireEvent.click(screen.getByLabelText('跳過和前一張幾乎一樣的畫面'));
  await set('最大寬度', '1280');
  await set('圖片格式', 'image/png');
  await click('開始截圖');
  expect(request()).toMatchObject({ times: [7.5, 22.5, 37.5, 52.5], skipSame: true, size: { width: 1280, height: 720 }, type: 'image/png' });
  expect(status()).toContain('截了 2 張，跳過 2 張');
  await set('張數', '6');
  expect(status()).toBe('會截 6 張');
  expect(screen.queryByLabelText('截下來的畫面')).toBeNull();
});

it('lays the chosen pictures out on one sheet', async () => {
  await open();
  await click('開始截圖');
  await choose(/拼成一張總覽/);
  const plan = () => drawSheet.mock.lastCall![2] as SheetPlan;
  expect([drawSheet.mock.lastCall![1].length, plan().columns, drawSheet.mock.lastCall![3]]).toEqual([12, 3, { background: '#ffffff', showTime: true }]);
  expect(status()).toContain(`總覽 ${plan().width} × ${plan().height}`);
  await set('一排幾張', '4');
  fireEvent.click(screen.getByLabelText('每張附上影片的時間'));
  fireEvent.click(screen.getByRole('checkbox', { name: '第 1 張' }));
  await act(async () => undefined);
  expect([drawSheet.mock.lastCall![1].length, plan().columns, drawSheet.mock.lastCall![3].showTime]).toEqual([11, 4, false]);
  await click('下載 JPEG');
  expect(saved).toEqual(['talk-overview.jpg']);
});

it('refuses too many pictures, and a stopped run leaves nothing behind', async () => {
  await open();
  await set('間隔（秒）', '0.1');
  expect(screen.getByRole('alert').textContent).toBe('這樣會截 600 張，最多 300 張。請把間隔拉長，或只截其中一段。');
  expect(button('開始截圖').disabled).toBe(true);
  await set('間隔（秒）', '10');
  let signal: AbortSignal | undefined;
  takeShots.mockImplementationOnce((_: ShotsRequest, given: AbortSignal) => { signal = given; return new Promise(() => undefined); });
  await click('開始截圖');
  await click('取消');
  expect([signal!.aborted, status()]).toEqual([true, '已取消']);
});

it('says why a video cannot be read', async () => {
  inspectVideo.mockResolvedValue({ ...info, codec: 'hevc', decodable: false });
  await open();
  expect(screen.getByRole('alert').textContent).toContain('不能截圖');
});
