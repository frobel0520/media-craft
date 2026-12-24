// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useSkipCuts } from './CutFields';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('skips the cut parts while playing, but not while paused', () => {
  let next: (() => void) | null = null;
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => { next = run; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { next = null; });
  const video = Object.assign(new EventTarget(), { currentTime: 0, paused: true, seeking: false });
  const player = { current: video as unknown as HTMLVideoElement };
  const cuts = [{ startSec: 3, endSec: 5 }];
  const { rerender } = renderHook(({ list }) => useSkipCuts(player, list), { initialProps: { list: cuts } });

  video.currentTime = 4;
  expect(next).toBeNull();
  video.currentTime = 2.9;
  video.dispatchEvent(new Event('play'));
  next!();
  expect(video.currentTime).toBe(2.9);
  video.currentTime = 3.01;
  next!();
  expect(video.currentTime).toBe(5);
  video.dispatchEvent(new Event('pause'));
  expect(next).toBeNull();

  // 播放中才剪掉時也要馬上跳過；還原之後就不再跳。
  video.paused = false;
  video.currentTime = 7.5;
  rerender({ list: [...cuts, { startSec: 7, endSec: 8 }] });
  expect(video.currentTime).toBe(8);
  rerender({ list: [] });
  expect(next).toBeNull();
});
