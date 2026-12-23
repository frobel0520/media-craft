// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ClipTrim } from '../lib/video-merge-plan';
import { TrimDialog } from './TrimDialog';

vi.mock('../lib/video-merge', () => ({ drawFilmstrip: vi.fn() }));

const media = { play: vi.fn(async () => undefined), pause: vi.fn() };

beforeEach(() => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:clip', revokeObjectURL: () => undefined }));
  media.play.mockClear();
  media.pause.mockClear();
  Object.assign(HTMLMediaElement.prototype, media);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(trim: ClipTrim | null = null, durationSec = 10.009) {
  const onApply = vi.fn();
  render(<TrimDialog file={new File(['x'], 'clip.mp4')} durationSec={durationSec} trim={trim} onApply={onApply} onClose={vi.fn()} />);
  return onApply;
}
const player = () => screen.getByLabelText<HTMLVideoElement>('影片預覽');
const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const load = (videoWidth: number) => {
  Object.defineProperty(player(), 'videoWidth', { value: videoWidth });
  fireEvent.loadedMetadata(player());
};

it('shows the frame at the edge being moved, and applies the range', () => {
  const onApply = open();
  fireEvent.keyDown(screen.getByRole('slider', { name: '開始位置' }), { key: 'ArrowRight', shiftKey: true });
  expect(player().currentTime).toBe(1);
  fireEvent.keyDown(screen.getByRole('slider', { name: '結束位置' }), { key: 'ArrowLeft' });
  expect(player().currentTime).toBe(9.9);
  click('套用');
  expect(onApply).toHaveBeenCalledWith({ startSec: 1, endSec: 9.9 });
});

it('takes the edges from the frame on screen, in either order', () => {
  const onApply = open();
  player().currentTime = 7.5;
  click('從目前畫面開始');
  player().currentTime = 3.25;
  click('到目前畫面結束');
  expect([field('開始秒數').value, field('結束秒數').value]).toEqual(['0', '3.25']);
  player().currentTime = 1.5;
  click('從目前畫面開始');
  click('套用');
  expect(onApply).toHaveBeenCalledWith({ startSec: 1.5, endSec: 3.25 });
});

it('does not disturb the other edge while a number is being typed', () => {
  open({ startSec: 5, endSec: 8 });
  fireEvent.change(field('結束秒數'), { target: { value: '1' } });
  expect(field('開始秒數').value).toBe('5');
  fireEvent.change(field('結束秒數'), { target: { value: '9.75' } });
  fireEvent.blur(field('結束秒數'));
  expect([field('開始秒數').value, field('結束秒數').value]).toEqual(['5', '9.75']);
});

it('treats the full length as not trimmed', () => {
  const onApply = open({ startSec: 2, endSec: 4 });
  load(640);
  expect(player().currentTime).toBe(2);
  fireEvent.keyDown(screen.getByRole('slider', { name: '開始位置' }), { key: 'Home' });
  fireEvent.keyDown(screen.getByRole('slider', { name: '結束位置' }), { key: 'End' });
  click('套用');
  expect(onApply).toHaveBeenLastCalledWith(null);
  click('恢復整部');
  expect(onApply).toHaveBeenLastCalledWith(null);
});

it('plays the kept part and stops where it ends', async () => {
  open({ startSec: 2, endSec: 4 });
  click('▶ 播放選取的片段');
  expect(player().currentTime).toBe(2);
  expect(media.play).toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '■ 停止' })).toBeTruthy();
  player().currentTime = 4.01;
  await vi.waitFor(() => expect(media.pause).toHaveBeenCalled());
  fireEvent.pause(player());
  expect(screen.getByRole('button', { name: '▶ 播放選取的片段' })).toBeTruthy();
});

it('can still trim a video the player cannot show', () => {
  const onApply = open();
  load(0);
  expect(screen.queryByLabelText('影片預覽')).toBeNull();
  expect(screen.getByText(/無法預覽這部影片，但仍然可以剪/)).toBeTruthy();
  fireEvent.change(field('開始秒數'), { target: { value: '3' } });
  click('套用');
  expect(onApply).toHaveBeenCalledWith({ startSec: 3, endSec: 10 });
});
