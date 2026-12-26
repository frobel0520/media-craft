import { describe, expect, it, vi } from 'vitest';
import type { Box } from './crop-box';
import type { PatchReader } from './follow-box';
import { adjustPath, followFrames, joinPath, pathArea, pathBox, type FollowFrame, type FollowPath } from './follow-path';

const SIZE = { width: 320, height: 180 };
/** 固定的亂數紋理，每塊 `cell` 像素。 */
function texture(seed: number, cell: number) {
  return (x: number, y: number, channel: number) => {
    const at = Math.sin((Math.floor(x / cell) * 127.1 + Math.floor(y / cell) * 311.7 + channel * 74.7 + seed) * 0.913) * 43758.5453;
    return 40 + (at - Math.floor(at)) * 170;
  };
}
const [ground, thing, pillar] = [texture(1, 7), texture(50, 6), texture(99, 5)];
interface Scene { box: Box | null; hides?: Box; light?: number }
const holds = ({ x, y, width, height }: Box, px: number, py: number) => px >= x && py >= y && px < x + width && py < y + height;

/** 直接算出每個像素，不必真的畫。東西的花紋跟著方框縮放。 */
const reader = ({ box, hides, light = 1 }: Scene): PatchReader => (area, width, height) => {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const [x, y] = [area.x + (column + 0.5) / width * area.width, area.y + (row + 0.5) / height * area.height];
      if (x < 0 || y < 0 || x >= SIZE.width || y >= SIZE.height) continue;
      const to = (row * width + column) * 4;
      for (let channel = 0; channel < 3; channel++) {
        pixels[to + channel] = light * (hides && holds(hides, x, y) ? pillar(x, y, channel)
          : box && holds(box, x, y) ? thing((x - box.x) / box.width * 48, (y - box.y) / box.height * 36, channel) : ground(x, y, channel));
      }
      pixels[to + 3] = 255;
    }
  }
  return pixels;
};
async function* play(scenes: readonly Scene[], fps = 20): AsyncGenerator<FollowFrame> {
  for (const [index, scene] of scenes.entries()) yield { atSec: index / fps, read: reader(scene) };
}
const watch = (scenes: readonly Scene[], signal = new AbortController().signal, onFrame = vi.fn()) => followFrames(play(scenes), scenes[0]!.box!, SIZE, { signal, onFrame });
const away = (one: Box, two: Box) => Math.max(Math.abs(one.x - two.x), Math.abs(one.y - two.y), Math.abs(one.width - two.width), Math.abs(one.height - two.height));
const inside = (area: Box, box: Box) => area.x <= box.x && area.y <= box.y && area.x + area.width >= box.x + box.width && area.y + area.height >= box.y + box.height;
const start = { x: 40, y: 60, width: 48, height: 36 };
const moved = (x: number, y: number, scale = 1): Box => ({ x: start.x + x, y: start.y + y, width: 48 * scale, height: 36 * scale });

describe('following what is inside the box', () => {
  it('stays on it while it moves, grows and gets darker', async () => {
    const scenes = Array.from({ length: 40 }, (_, at): Scene => ({ box: moved(at * 3, Math.sin(at / 6) * 25, 1 + at / 80), light: 1 - at / 90 }));
    const { points, unsure, lostSec } = await watch(scenes);
    expect([points.length, unsure, lostSec]).toEqual([40, [], null]);
    for (const [index, { box }] of points.entries()) expect(away(box, scenes[index]!.box!)).toBeLessThan(6);
  });

  it('finds it again after something passed in front, and says when it was hidden', async () => {
    const hides = { x: 120, y: 0, width: 80, height: 180 };
    const scenes = Array.from({ length: 60 }, (_, at): Scene => ({ box: moved(at * 3, 0), hides }));
    const path = await watch(scenes);
    expect(path.lostSec).toBeNull();
    expect(path.unsure).toHaveLength(1);
    const [{ startSec, endSec }] = path.unsure as [{ startSec: number; endSec: number }];
    // 第 27 到 37 格完全看不到。
    expect(startSec).toBeLessThanOrEqual(1.35);
    expect(endSec).toBeGreaterThanOrEqual(1.9);
    expect(away(pathBox(path, 2.95), scenes[59]!.box!)).toBeLessThan(5);
    // 看不清楚的時候寧可多遮：露在柱子左邊與右邊的部分，每一格都在遮住的範圍裡。
    for (const [index, { box }] of scenes.entries()) {
      const { x, width } = box!;
      const left = { ...box!, width: Math.min(width, hides.x - x) };
      const from = Math.max(x, hides.x + hides.width);
      for (const seen of [left, { ...box!, x: from, width: x + width - from }]) {
        if (seen.width > 0) expect(inside(pathArea(path, index / 20, index / 20), seen)).toBe(true);
      }
    }
  });

  it('leaves more room while it is hidden, because it may turn there', async () => {
    const hides = { x: 110, y: 0, width: 90, height: 180 };
    // 在柱子後面往上轉，出來時的高度和進去時不同。
    const scenes = Array.from({ length: 60 }, (_, at): Scene => ({ box: moved(at * 3, -Math.max(0, Math.min(at, 44) - 24) * 1.5), hides }));
    const path = await watch(scenes);
    expect(path.lostSec).toBeNull();
    expect(path.unsure).toHaveLength(1);
    for (const [index, { box }] of scenes.entries()) {
      const from = Math.max(box!.x, hides.x + hides.width);
      const seen = { ...box!, x: from, width: box!.x + box!.width - from };
      if (seen.width > 0) expect(inside(pathArea(path, index / 20, index / 20), seen)).toBe(true);
    }
  });

  it('stops where it disappeared instead of following something else', async () => {
    const scenes = Array.from({ length: 100 }, (_, at): Scene => ({ box: at < 25 ? moved(at, 0) : null }));
    const onFrame = vi.fn();
    const { points, lostSec } = await watch(scenes, undefined, onFrame);
    expect(lostSec).toBe(1.25);
    expect(points.at(-1)!.atSec).toBe(1.25);
    expect(away(points.at(-1)!.box, moved(24, 0))).toBeLessThan(4);
    // 找了 3 秒就停，不必看完整部。
    expect(onFrame.mock.lastCall![0]).toBeLessThan(4.5);
  });

  it('covers the edge while it leaves the picture', async () => {
    const scenes = Array.from({ length: 90 }, (_, at): Scene => ({ box: moved(180 + at * 5, 0) }));
    const path = await followFrames(play(scenes), scenes[0]!.box!, SIZE, { signal: new AbortController().signal, onFrame: vi.fn() });
    expect(path.lostSec).toBeGreaterThan(0.4);
    for (const [index, { box }] of scenes.entries()) {
      const seen = { ...box!, width: Math.min(box!.width, SIZE.width - box!.x) };
      if (seen.width > 0) expect(inside(pathArea(path, index / 20, index / 20), seen)).toBe(true);
    }
  });

  it('keeps what it has when it is stopped halfway', async () => {
    const job = new AbortController();
    const { points, lostSec } = await watch(Array.from({ length: 30 }, (_, at): Scene => ({ box: moved(at, 0) })), job.signal, vi.fn((sec: number) => { if (sec >= 0.5) job.abort(); }));
    expect([points.length, lostSec]).toEqual([11, null]);
  });
});

describe('the path', () => {
  const at = (atSec: number, x: number) => ({ atSec, box: { x, y: 0, width: 100, height: 50 } });
  const path: FollowPath = { points: [at(1, 0), at(1.1, 10), at(1.2, 20), at(2, 100)], unsure: [{ startSec: 1.1, endSec: 1.2 }] };

  it('stays at the ends outside its time', () => {
    expect([0, 1, 1.099, 1.1, 1.15, 1.9, 9].map((sec) => pathBox(path, sec).x)).toEqual([0, 0, 10, 10, 10, 20, 100]);
  });

  it('covers every place passed, and a little more', () => {
    expect(pathArea(path, 1.5, 1.6)).toEqual({ x: 8, y: -6, width: 124, height: 62 });
    const wide = pathArea(path, 1, 1.2);
    expect([wide.x < 0, wide.x + wide.width > 120]).toEqual([true, true]);
  });

  it('moves the rest along when one place is corrected', () => {
    const next = adjustPath(path, 1.1, path.points[1]!.box, { x: 30, y: 10, width: 200, height: 50 });
    expect(next.points.map(({ box }) => [box.x, box.y, box.width])).toEqual([[0, 0, 100], [30, 10, 200], [40, 10, 200], [120, 10, 200]]);
  });

  it('replaces only what comes after a new start', () => {
    const joined = joinPath(path, { points: [at(1.15, 500), at(1.3, 510)], unsure: [] });
    expect(joined.points.map(({ box }) => box.x)).toEqual([0, 10, 500, 510]);
    expect(joined.unsure).toEqual([]);
    expect(joinPath(undefined, path)).toEqual(path);
  });
});
