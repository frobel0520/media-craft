import { describe, expect, it } from 'vitest';
import { countProblem } from './sticker';
import {
  MOTIONS, MOVING_COUNTS, MOVING_MAX_FRAMES, MOVING_MIN_FRAMES, MOVING_SECONDS, movementOf, placeMoving, playsWithin, sampleTimes, SPEEDS, STILL, type Speed,
} from './sticker-motion';

const area = { x: 10, y: 10, width: 300, height: 250 };
/** 圖案四個角在每一格的位置。 */
function corners(content: { width: number; height: number }, movement: ReturnType<typeof movementOf>) {
  const box = placeMoving(content, area, movement);
  return movement.poses.flatMap(({ x, y, turn, wide, tall }) => [[0, 0], [1, 0], [0, 1], [1, 1]].map(([right, down]) => {
    const [dx, dy] = [(right! - movement.pivot[0]) * box.width * wide, (down! - movement.pivot[1]) * box.height * tall];
    const angle = (turn * Math.PI) / 180;
    return [
      box.x + (movement.pivot[0] + x) * box.width + dx * Math.cos(angle) - dy * Math.sin(angle),
      box.y + (movement.pivot[1] + y) * box.height + dx * Math.sin(angle) + dy * Math.cos(angle),
    ];
  }));
}

it('fits a still drawing inside the area and centres it', () => {
  expect(placeMoving({ width: 100, height: 100 }, { x: 10, y: 10, width: 350, height: 300 }, STILL)).toEqual({ x: 35, y: 10, width: 300, height: 300 });
  expect(placeMoving({ width: 700, height: 100 }, { x: 10, y: 10, width: 350, height: 220 }, STILL)).toEqual({ x: 10, y: 95, width: 350, height: 50 });
});

describe.each(MOTIONS)('$label', ({ id }) => {
  it.each(Object.keys(SPEEDS) as Speed[])('stays inside the sticker and uses the space at %s speed', (speed) => {
    for (const content of [{ width: 300, height: 300 }, { width: 500, height: 120 }, { width: 90, height: 400 }]) {
      const points = corners(content, movementOf(id, speed));
      const [xs, ys] = [points.map(([x]) => x!), points.map(([, y]) => y!)];
      const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      expect(Math.min(left - area.x, area.x + area.width - right, top - area.y, area.y + area.height - bottom)).toBeGreaterThan(-1e-6);
      expect(Math.min(area.width - (right - left), area.height - (bottom - top))).toBeCloseTo(0, 6);
    }
  });

  it('starts in a natural pose and keeps moving', () => {
    const { poses } = movementOf(id, 'normal');
    expect(poses[0]).toMatchObject({ turn: 0, wide: 1, tall: 1 });
    expect(new Set(poses.map((pose) => JSON.stringify(pose))).size).toBeGreaterThan(4);
    // 不能有哪一格是空白的。
    expect(Math.min(...poses.flatMap(({ wide, tall }) => [Math.abs(wide), Math.abs(tall)]))).toBeGreaterThan(0.05);
  });
});

describe('sampleTimes', () => {
  it('takes every frame of a short clip once and plays it for a whole second', () => {
    const { times, seconds } = sampleTimes(0, 1.2, 12);
    expect(seconds).toBe(1);
    expect(times.map((time) => Math.floor(time / 0.1 + 1e-9))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it('repeats a very short clip instead of slowing it down', () => {
    const { times, seconds } = sampleTimes(2, 0.5, 6);
    expect([seconds, times.length]).toEqual([1, 12]);
    expect(times.map((time) => Math.floor((time - 2) / (0.5 / 6) + 1e-9))).toEqual([0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 5]);
  });

  it('stays within the limits', () => {
    for (const [length, frames] of [[4, 120], [0.1, 2], [2.4, 3], [3.6, 40]] as const) {
      const { times, seconds } = sampleTimes(1, length, frames);
      expect(times.length).toBeGreaterThanOrEqual(MOVING_MIN_FRAMES);
      expect(times.length).toBeLessThanOrEqual(MOVING_MAX_FRAMES);
      expect(Number.isInteger(seconds) && seconds >= 1 && seconds * playsWithin(seconds) <= MOVING_SECONDS).toBe(true);
      expect(Math.min(...times)).toBeGreaterThanOrEqual(1);
      expect(Math.max(...times)).toBeLessThan(1 + length);
    }
  });
});

it('repeats as often as four seconds allow', () => expect([1, 2, 3, 4].map(playsWithin)).toEqual([4, 2, 1, 1]));

it('asks for 8, 16 or 24 stickers', () => {
  expect(countProblem(16, { name: 'LINE', counts: MOVING_COUNTS })).toBe('');
  expect(countProblem(9, { name: 'LINE', counts: MOVING_COUNTS })).toBe('LINE 一組要 8、16 或 24 張，請再加 7 張或移除 1 張');
});
