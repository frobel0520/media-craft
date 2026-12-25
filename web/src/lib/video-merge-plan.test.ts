import { describe, expect, it } from 'vitest';
import { describeMergeProblem, planMerge, setTrimEdge, type MergeClip } from './video-merge-plan';
import type { VideoInfo } from './video-problem';

const MB = 1024 ** 2;
const info = (patch: Partial<VideoInfo> = {}): VideoInfo => ({
  codec: 'avc', decodable: true, hasAudio: true, audioDecodable: true, width: 1920, height: 1080, durationSec: 10, ...patch,
});
const clip = (patch: Partial<VideoInfo> = {}, bytes = 100 * MB): MergeClip => ({ bytes, info: info(patch), trim: null });

describe('planMerge', () => {
  it('follows the first video and keeps sides even, which H.264 needs', () => {
    expect(planMerge([clip({ width: 1081, height: 607 }), clip()], 'first', 'high', true)).toMatchObject({ width: 1082, height: 608, durationSec: 20 });
    expect(planMerge([clip()], 'portrait', 'high', true)).toMatchObject({ width: 1080, height: 1920 });
  });

  it('estimates the size from the picture, the sound and the length', () => {
    const plan = planMerge([clip(), clip()], 'first', 'medium', true);
    expect(plan.videoBitsPerSecond).toBe(1920 * 1080 * 30 * 0.08);
    expect(plan.estimatedBytes).toBe(((plan.videoBitsPerSecond + 128_000) * 20) / 8);
    expect(planMerge([clip(), clip()], 'first', 'low', true).estimatedBytes).toBeLessThan(plan.estimatedBytes);
  });

  it('does not inflate videos that were small to begin with', () => {
    // 1 MB、10 秒大約是 839 kbps。
    const plan = planMerge([clip({}, MB), clip({}, MB)], 'first', 'high', true);
    expect(plan.videoBitsPerSecond).toBe(Math.round((MB * 8 * 1.5) / 10));
  });

  it('reserves nothing for sound when it is off or no video has any', () => {
    expect(planMerge([clip()], 'first', 'high', false).audioBitsPerSecond).toBe(0);
    expect(planMerge([clip({ audioDecodable: false })], 'first', 'high', true).audioBitsPerSecond).toBe(0);
    expect(planMerge([clip({ audioDecodable: false }), clip()], 'first', 'high', true).audioBitsPerSecond).toBeGreaterThan(0);
  });

  it('counts only the part that is kept, without raising the quality of what is left', () => {
    const whole = planMerge([clip({}, MB), clip({}, MB)], 'first', 'high', true);
    const trimmed = planMerge([{ ...clip({}, MB), trim: { startSec: 2, endSec: 4.5 } }, clip({}, MB)], 'first', 'high', true);
    expect(trimmed.durationSec).toBe(12.5);
    expect(trimmed.videoBitsPerSecond).toBe(whole.videoBitsPerSecond);
    expect(trimmed.estimatedBytes).toBe(Math.round((whole.estimatedBytes * 12.5) / 20));
  });

  it('counts the time two videos play together only once', () => {
    const plan = planMerge([clip(), clip()], 'first', 'medium', true, { kind: 'fade', seconds: 2 });
    expect(plan).toMatchObject({ durationSec: 18, joins: [2] });
    expect(plan.estimatedBytes).toBe(((plan.videoBitsPerSecond + 128_000) * 18) / 8);
  });

  it('gives usable numbers before any video is added', () => {
    expect(planMerge([], 'first', 'high', true)).toMatchObject({ durationSec: 0, estimatedBytes: 0 });
  });
});

describe('setTrimEdge', () => {
  const range = { startSec: 2, endSec: 6 };

  it('moves one edge and keeps the other', () => {
    expect(setTrimEdge(range, 'start', 3.456, 10)).toEqual({ startSec: 3.46, endSec: 6 });
    expect(setTrimEdge(range, 'end', 8, 10)).toEqual({ startSec: 2, endSec: 8 });
  });

  it('lets either edge be set first: the other one gives way when they cross', () => {
    expect(setTrimEdge(range, 'start', 7, 10)).toEqual({ startSec: 7, endSec: 10 });
    expect(setTrimEdge(range, 'end', 1, 10)).toEqual({ startSec: 0, endSec: 1 });
  });

  it('always leaves something to play, even at the very ends or in a tiny video', () => {
    expect(setTrimEdge(range, 'start', 10, 10)).toEqual({ startSec: 9.8, endSec: 10 });
    expect(setTrimEdge(range, 'end', 0, 10)).toEqual({ startSec: 0, endSec: 0.2 });
    // GIF 只選一格也可以。
    expect(setTrimEdge(range, 'end', 2.05, 10, 0.01)).toEqual({ startSec: 2, endSec: 2.05 });
    expect(setTrimEdge({ startSec: 0, endSec: 0.1 }, 'start', 0.05, 0.1)).toEqual({ startSec: 0, endSec: 0.1 });
  });
});

describe('describeMergeProblem', () => {
  it('accepts videos the browser can read, with or without sound', () => {
    expect(describeMergeProblem(info())).toBeNull();
    expect(describeMergeProblem(info({ hasAudio: false, audioDecodable: false }))).toBeNull();
  });

  it('explains each reason a video cannot be merged', () => {
    expect(describeMergeProblem(null)).toContain('讀不到');
    expect(describeMergeProblem(info({ codec: undefined }))).toContain('沒有影像');
    expect(describeMergeProblem(info({ codec: 'hevc', decodable: false }))).toMatch(/HEVC（H\.265）.*不能合併.*最相容/);
  });
});
