// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GifPlayer, previewScale, type GifFrame } from './gif-player';

const frames = [10, 5, 20].map((delay, index, all): GifFrame => {
  const start = all.slice(0, index).reduce((sum, value) => sum + value, 0);
  return { picture: { close: vi.fn() } as unknown as ImageBitmap, startSec: start / 100, endSec: (start + delay) / 100 };
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('always stands at the start of a frame', () => {
  const player = new GifPlayer(frames);
  const seen: number[] = [];
  player.addEventListener('timeupdate', () => seen.push(player.index));
  player.currentTime = 0.12;
  expect([player.index, player.currentTime, player.frameEnd]).toEqual([1, 0.1, 0.15]);
  player.currentTime = 0.15;
  expect(player.index).toBe(2);
  player.currentTime = 9;
  expect(player.index).toBe(2);
  player.show(-3);
  expect(player.picture).toBe(frames[0]!.picture);
  expect(seen).toEqual([1, 2, 2, 0]);
});

it('shows every frame as long as the GIF does, and starts over', () => {
  const player = new GifPlayer(frames);
  player.play();
  const after = (ms: number) => {
    vi.advanceTimersByTime(ms);
    return player.index;
  };
  expect([after(99), after(1), after(50), after(199), after(1)]).toEqual([0, 1, 2, 2, 0]);
  player.pause();
  expect(after(1000)).toBe(0);
  player.close();
  expect(frames.every(({ picture }) => vi.mocked(picture.close).mock.calls.length === 1)).toBe(true);
});

it('plays only the chosen frames, but can still show the others', () => {
  const player = new GifPlayer(frames);
  player.range = { first: 1, end: 2 };
  player.play();
  vi.advanceTimersByTime(100);
  expect(player.index).toBe(1);
  vi.advanceTimersByTime(50);
  expect(player.index).toBe(1);
  player.show(2);
  expect(player.index).toBe(2);
  player.close();
});

it('shrinks the preview only when the frames would not fit in memory', () => {
  expect(previewScale(480, 320, 40)).toBe(1);
  expect(previewScale(2560, 1000, 1)).toBe(0.5);
  const scale = previewScale(800, 600, 500);
  expect(800 * scale * 600 * scale * 500).toBeCloseTo(40_000_000, 0);
});
