import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adjustPlan, MB, minimumTargetBytes, planForSize, transcodeToSize, type SizePlan, type SizeStage } from './video-target';
import type { TranscodeRequest, VideoRunResult } from './video-runner';

const input = {
  targetBytes: 10 * MB, seconds: 60, width: 1920, height: 1080, fps: 30, hasAudio: true,
  formatId: 'mp4-h264' as const, maxVideoBitsPerSecond: 20_000_000, source: { bitsPerSecond: 16_000_000, width: 1920, height: 1080 },
};

describe('planForSize', () => {
  it('fits video, sound and file overhead into the limit', () => {
    const plan = planForSize(input);
    expect(plan.audioBitsPerSecond).toBe(128_000);
    expect(((plan.videoBitsPerSecond + plan.audioBitsPerSecond) * 60) / 8).toBeCloseTo(9.7 * MB, -2);
    expect(planForSize({ ...input, hasAudio: false })).toMatchObject({ audioBitsPerSecond: 0, videoBitsPerSecond: plan.videoBitsPerSecond + 128_000 });
  });

  it('picks the largest picture the bitrate can carry, never larger than the source', () => {
    const size = (change: Partial<typeof input>) => {
      const { width, height } = planForSize({ ...input, ...change });
      return `${width}x${height}`;
    };
    expect(size({ targetBytes: 100 * MB })).toBe('1920x1080');
    expect(size({})).toBe('960x540');
    expect(size({ seconds: 600, targetBytes: 20 * MB })).toBe('426x240');
    expect(size({ width: 1080, height: 1920 })).toBe('540x960');
    expect(size({ width: 640, height: 360, targetBytes: 100 * MB })).toBe('640x360');
  });

  it('keeps simple pictures such as screen recordings larger, so text stays readable', () => {
    const plan = planForSize({ ...input, targetBytes: 4 * MB, source: { ...input.source, bitsPerSecond: 800_000 } });
    expect(plan.height).toBeGreaterThanOrEqual(900);
  });

  it('does not spend more than the source is worth', () => {
    expect(planForSize({ ...input, targetBytes: 500 * MB, maxVideoBitsPerSecond: 6_000_000 }).videoBitsPerSecond).toBe(6_000_000);
  });

  it('knows how small a clip can get', () => {
    expect(minimumTargetBytes(600, true, 8_000_000) / MB).toBeCloseTo(19, 0);
    expect(minimumTargetBytes(600, false, 8_000_000) / MB).toBeCloseTo(11.6, 0);
    expect(minimumTargetBytes(600, false, 100_000) / MB).toBeCloseTo(3.9, 0);
  });
});

describe('adjustPlan', () => {
  const plan: SizePlan = { videoBitsPerSecond: 800_000, audioBitsPerSecond: 0, width: 1280, height: 720 };

  it('lowers the bitrate when the encoder follows it', () => {
    const next = adjustPlan(plan, 1 * MB, 1.02 * MB, 10);
    expect(next).toMatchObject({ width: 1280, height: 720 });
    expect(next.videoBitsPerSecond).toBeLessThan(740_000);
  });

  it('shrinks the picture when the encoder ignores the bitrate', () => {
    const next = adjustPlan(plan, 1 * MB, 4 * MB, 10);
    expect(next.height).toBeLessThan(330);
    expect(next.width / next.height).toBeCloseTo(16 / 9, 1);
    expect(next.videoBitsPerSecond).toBe(680_000);
  });
});

describe('transcodeToSize', () => {
  const revoked: string[] = [];
  beforeEach(() => {
    revoked.length = 0;
    vi.stubGlobal('URL', { revokeObjectURL: (url: string) => revoked.push(url) });
  });
  afterEach(() => vi.unstubAllGlobals());

  const plan: SizePlan = { videoBitsPerSecond: 800_000, audioBitsPerSecond: 96_000, width: 1280, height: 720 };
  /** 依序回傳這些大小；記下每次的要求。 */
  function setup(seconds: number, sizes: Array<number | ((request: TranscodeRequest) => number | null)>, speed = 1) {
    const calls: TranscodeRequest[] = [];
    const stages: SizeStage[] = [];
    let abort = () => {};
    const request = {
      keepAudio: true, speed, trimStartSec: 0, trimEndSec: seconds * speed, durationSec: seconds * speed,
      onProgress: () => {}, registerAbort: (fn: () => void) => { abort = fn; },
    } as unknown as TranscodeRequest;
    const run = (change: Partial<SizePlan> = {}, extra: Partial<TranscodeRequest> = {}) => transcodeToSize({
      request: { ...request, ...extra }, targetBytes: 1 * MB, plan: { ...plan, ...change }, onStage: (stage) => stages.push(stage),
      transcode: async (next) => {
        next.registerAbort(() => {});
        calls.push(next);
        const size = sizes[calls.length - 1];
        const byteLength = typeof size === 'function' ? size(next) : size;
        return byteLength === null ? null : ({ url: `v${calls.length}`, byteLength } as VideoRunResult);
      },
    });
    return { calls, stages, run, abort: () => abort() };
  }

  it('encodes short clips once when the first try fits', async () => {
    const { calls, stages, run } = setup(20, [900_000]);
    expect(await run()).toEqual({ url: 'v1', byteLength: 900_000 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ maxWidth: 1280, videoBitsPerSecond: 800_000, keepAudio: true, keepQuality: false });
    expect(stages).toEqual(['encoding']);
  });

  it('counts the repeated length when it lowers the quality', async () => {
    const bitrates = async (scale: number) => {
      const calls: number[] = [];
      const request = { speed: 1, trimStartSec: 0, trimEndSec: 10, durationSec: 10, onProgress: () => {}, registerAbort: () => {} } as unknown as TranscodeRequest;
      await transcodeToSize({ request, targetBytes: 1 * MB, plan, onStage: () => {}, scale, transcode: async (next) => {
        calls.push(next.videoBitsPerSecond);
        return { url: 'v', byteLength: calls.length === 1 ? 2 * MB : 1 } as VideoRunResult;
      } });
      return calls;
    };
    const [once, repeated] = [await bitrates(1), await bitrates(3)];
    expect(repeated[0]).toBe(once[0]);
    expect(repeated[1]).toBeLessThan(once[1]!);
  });

  it('tries again smaller when the result is over the limit', async () => {
    const { calls, stages, run } = setup(20, [4_000_000, 950_000]);
    expect((await run())?.url).toBe('v2');
    expect(calls[1].maxWidth).toBeLessThan(1280);
    expect(stages).toEqual(['encoding', 'retrying']);
    expect(revoked).toEqual(['v1']);
  });

  it('says so when even the lowest quality is over the limit, and keeps the smallest', async () => {
    const { run } = setup(20, [3_000_000, 1_400_000, 1_500_000]);
    expect(await run()).toMatchObject({ url: 'v2', byteLength: 1_400_000, overTarget: true });
    expect(revoked).toEqual(['v1', 'v3']);
  });

  it('turns the sound off when nothing is reserved for it', async () => {
    const { calls, run } = setup(20, [900_000]);
    await run({ audioBitsPerSecond: 0 });
    // 位元率 0 會讓快速轉檔失敗，改成邊播放邊錄製，慢很多。
    expect(calls[0].keepAudio).toBe(false);
  });

  it('samples long clips first, and only looks closer when the samples are too big', async () => {
    // 200 秒：每 5 秒最多 25,000 位元組。
    const lowRate = { videoBitsPerSecond: 40_000, audioBitsPerSecond: 0 };
    const fits = setup(200, [20_000, 20_000, 900_000]);
    await fits.run(lowRate);
    expect(fits.stages).toEqual(['sampling', 'encoding']);
    expect(fits.calls.map(({ trimStartSec, trimEndSec }) => [trimStartSec, trimEndSec])).toEqual([[48.75, 53.75], [146.25, 151.25], [0, 200]]);

    // 開頭的影格很大，之後每 5 秒只增加 15,000，全部加起來不會超過，畫面就不必縮小。
    const still = setup(200, [90_000, 90_000, 105_000, 105_000, 700_000]);
    await still.run(lowRate);
    expect(still.calls.at(-1)).toMatchObject({ maxWidth: 1280 });

    const busy = setup(200, [90_000, 90_000, 180_000, 180_000, 20_000, 20_000, 900_000]);
    expect((await busy.run(lowRate))?.url).toBe('v7');
    expect(busy.calls.at(-1)!.maxWidth).toBeLessThan(1280);
    expect(revoked).not.toContain('v7');
  });

  it('samples the same output length when the speed changes', async () => {
    const { calls, run } = setup(200, [20_000, 20_000, 900_000], 2);
    await run({ videoBitsPerSecond: 40_000, audioBitsPerSecond: 0 });
    expect(calls[0].trimEndSec - calls[0].trimStartSec).toBe(10);
  });

  it('samples the parts that are kept, and cuts the middle only when encoding everything', async () => {
    const { calls, run } = setup(600, [20_000, 20_000, 900_000]);
    const kept = [{ startSec: 0, endSec: 100 }, { startSec: 500, endSec: 600 }];
    await run({ videoBitsPerSecond: 40_000, audioBitsPerSecond: 0 }, { kept });
    expect(calls.map(({ trimStartSec, trimEndSec, kept: parts }) => [trimStartSec, trimEndSec, parts])).toEqual([
      [48.75, 53.75, undefined], [546.25, 551.25, undefined], [0, 600, kept],
    ]);
  });

  it('stops everything when cancelled, even if a pass had just finished', async () => {
    const { calls, run, abort } = setup(20, [() => { abort(); return 4_000_000; }, 900_000]);
    expect(await run()).toBeNull();
    expect(calls).toHaveLength(1);
    expect(revoked).toEqual(['v1']);
  });
});
