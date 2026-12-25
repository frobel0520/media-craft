import { describe, expect, it } from 'vitest';
import type { Stereo } from './audio-join';
import { overlapShown, paintScene, planJoins, SoundBlender, type TransitionKind } from './video-transition';

describe('planJoins', () => {
  it('plays both videos during a fade, so the whole gets shorter', () => {
    expect(planJoins([10, 8, 6], { kind: 'fade', seconds: 1 })).toEqual({ starts: [0, 9, 16], joins: [1, 1], overlaps: true, totalSec: 22 });
  });

  it('keeps the length when it goes through black, or straight to the next one', () => {
    expect(planJoins([10, 8], { kind: 'black', seconds: 1 })).toEqual({ starts: [0, 10], joins: [1], overlaps: false, totalSec: 18 });
    expect(planJoins([10, 8], { kind: 'none', seconds: 1 })).toEqual({ starts: [0, 10], joins: [0], overlaps: false, totalSec: 18 });
  });

  it('shortens the transition for short videos, so two of them never meet in one video', () => {
    const { joins, starts, totalSec } = planJoins([5, 1, 5], { kind: 'push', seconds: 2 });
    expect([joins, starts, totalSec]).toEqual([[0.5, 0.5], [0, 4.5, 5], 10]);
    expect(planJoins([4], { kind: 'fade', seconds: 1 })).toEqual({ starts: [0], joins: [], overlaps: true, totalSec: 4 });
    expect(planJoins([], { kind: 'fade', seconds: 1 }).totalSec).toBe(0);
  });
});

/** 記下畫了哪一部、多透明、移到哪裡。 */
function sceneAt(kind: TransitionKind, index: number, atSec: number): string[] {
  const steps: string[] = [];
  let laid = -1;
  const context = {
    canvas: { width: 100, height: 50 }, globalAlpha: 1, fillStyle: '',
    drawImage(_: unknown, x: number) { steps.push(`${laid}@${x}×${this.globalAlpha.toFixed(2)}`); },
    fillRect() { steps.push(`黑×${this.globalAlpha.toFixed(2)}`); },
  };
  const scratch = { canvas: {} };
  const lengths = [10, 10];
  paintScene(context as never, scratch as never, planJoins(lengths, { kind, seconds: 2 }), lengths, kind, index, atSec, (target, each) => {
    if (target === scratch as never) laid = each;
    else steps.push(`${each}`);
  });
  expect(context.globalAlpha).toBe(1);
  return steps;
}

describe('paintScene', () => {
  it('fades the next video in over the one that ends', () => {
    expect(sceneAt('fade', 0, 8)).toEqual(['0']);
    expect(sceneAt('fade', 0, 8.5)).toEqual(['0', '1@0×0.25']);
    expect(sceneAt('fade', 0, 9.5)).toEqual(['0', '1@0×0.75']);
    expect(sceneAt('fade', 1, 10)).toEqual(['1']);
  });

  it('pushes the old picture out while the next one comes in from the right', () => {
    expect(sceneAt('push', 0, 9)).toEqual(['0@-50×1.00', '1@50×1.00']);
    // 起步比較慢。
    expect(sceneAt('push', 0, 8.5)).toEqual(['0@-16×1.00', '1@84×1.00']);
  });

  it('asks for the next video exactly when it says it needs it', () => {
    for (const [first, second, seconds] of [[4.1, 3.3, 0.7], [1.0333, 2.0667, 0.5], [7.7, 0.3, 1]] as const) {
      const lengths = [first, second];
      const plan = planJoins(lengths, { kind: 'fade', seconds });
      const canvas = { width: 100, height: 50 };
      const context = { canvas, drawImage() {}, fillRect() {} } as never;
      for (let frame = 0; frame / 30 < first; frame++) {
        const used = new Set<number>();
        paintScene(context, context, plan, lengths, 'fade', 0, frame / 30, (_, index) => used.add(index));
        expect(used.has(1)).toBe(overlapShown(plan, lengths, 0, frame / 30) > 0);
      }
    }
    const last = planJoins([4, 3], { kind: 'push', seconds: 1 });
    expect(overlapShown(last, [4, 3], 1, 6)).toBe(0);
    expect(overlapShown(planJoins([4, 3], { kind: 'black', seconds: 1 }), [4, 3], 0, 3.9)).toBe(0);
  });

  it('goes dark in the first half and comes back in the second', () => {
    expect(sceneAt('black', 0, 5)).toEqual(['0']);
    expect(sceneAt('black', 0, 9.25)).toEqual(['0', '黑×0.25']);
    expect(sceneAt('black', 1, 10)).toEqual(['1', '黑×1.00']);
    expect(sceneAt('black', 1, 10.75)).toEqual(['1', '黑×0.25']);
    expect(sceneAt('black', 1, 11)).toEqual(['1']);
  });
});

describe('SoundBlender', () => {
  const flat = (length: number, value: number): Stereo => [new Float32Array(length).fill(value), new Float32Array(length).fill(-value)];
  /** 每部用一個音量，切成 `size` 格一塊放進去。 */
  function blend(overlaps: boolean, clips: ReadonlyArray<{ frames: number; value: number }>, fade: number, size: number) {
    const blender = new SoundBlender(overlaps);
    const [left, right]: [number[], number[]] = [[], []];
    for (const [index, { frames, value }] of clips.entries()) {
      blender.begin(frames, index ? fade : 0, index + 1 < clips.length ? fade : 0);
      for (let at = 0; at < frames; at += size) {
        for (const piece of blender.push(flat(Math.min(size, frames - at), value))) {
          left.push(...piece[0]);
          right.push(...piece[1]);
        }
      }
    }
    return { left, right };
  }

  it('crosses over without a dip or a jump, whatever the size of the pieces', () => {
    for (const size of [7, 40, 1000]) {
      const { left, right } = blend(true, [{ frames: 200, value: 0.5 }, { frames: 150, value: 0.5 }, { frames: 100, value: 0.5 }], 40, size);
      expect(left).toHaveLength(200 + 150 + 100 - 2 * 40);
      expect(left.every((value) => Math.abs(value - 0.5) < 1e-6)).toBe(true);
      expect(right.every((value) => Math.abs(value + 0.5) < 1e-6)).toBe(true);
    }
  });

  it('moves evenly from one to the other', () => {
    const { left } = blend(true, [{ frames: 100, value: 1 }, { frames: 100, value: 0 }], 50, 30);
    expect(left).toHaveLength(150);
    expect(left[49]).toBe(1);
    expect(left[75]).toBeCloseTo(0.49);
    expect(left[100]).toBe(0);
  });

  it('gets quiet and loud again on the way through black, keeping the length', () => {
    const { left } = blend(false, [{ frames: 100, value: 1 }, { frames: 100, value: 1 }], 20, 33);
    expect(left).toHaveLength(200);
    expect(left[79]).toBe(1);
    expect(left[99]).toBeCloseTo(0.025);
    expect(left[100]).toBeCloseTo(0.025);
    expect(left[120]).toBe(1);
  });
});
