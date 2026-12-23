import { describe, expect, it } from 'vitest';
import { describeMergeProblem, planMerge, type MergeClip } from './video-merge-plan';
import type { VideoInfo } from './video-problem';

const MB = 1024 ** 2;
const info = (patch: Partial<VideoInfo> = {}): VideoInfo => ({
  codec: 'avc', decodable: true, hasAudio: true, audioDecodable: true, width: 1920, height: 1080, durationSec: 10, ...patch,
});
const clip = (patch: Partial<VideoInfo> = {}, bytes = 100 * MB): MergeClip => ({ bytes, info: info(patch) });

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

  it('gives usable numbers before any video is added', () => {
    expect(planMerge([], 'first', 'high', true)).toMatchObject({ durationSec: 0, estimatedBytes: 0 });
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
