import { describe, expect, it } from 'vitest';
import { cellAt, clock, defaultStep, LOOK, looksSame, planSheet, shotCount, shotName, shotTimes } from './video-shots-plan';

const range = (startSec: number, endSec: number) => ({ startSec, endSec });

describe('when to take a picture', () => {
  it('starts at the beginning and never lands on the very end', () => {
    expect(shotTimes(range(0, 20), 'every', 5)).toEqual([0, 5, 10, 15]);
    expect(shotTimes(range(0, 20.1), 'every', 5)).toEqual([0, 5, 10, 15, 20]);
    expect(shotTimes(range(3, 4), 'every', 0.3)).toEqual([3, 3.3, 3.6, 3.9]);
    expect(shotTimes(range(0, 2), 'every', 5)).toEqual([0]);
    // 0.1 不能剛好用二進位表示，累加久了也不會多一張。
    expect(shotTimes(range(0, 3), 'every', 0.1)).toHaveLength(30);
  });

  it('spreads a fixed number over the middle of equal parts', () => {
    expect(shotTimes(range(10, 20), 'count', 4)).toEqual([11.25, 13.75, 16.25, 18.75]);
    expect(shotCount(range(0, 36_000), 'every', 0.1)).toBe(360_000);
  });

  it('suggests an interval that gives a handful of pictures', () => {
    expect([8, 30, 60, 600, 7200].map(defaultStep)).toEqual([1, 2, 5, 30, 300]);
    expect(defaultStep(100_000)).toBe(600);
  });
});

it('names files so that they sort in order and say when', () => {
  expect(shotName('talk', 0, 12, 0, 'image/jpeg')).toBe('talk-01-00m00s.jpg');
  expect(shotName('talk', 9, 120, 65.9, 'image/png')).toBe('talk-010-01m05s.png');
  expect(shotName('talk', 2, 9, 3725, 'image/jpeg')).toBe('talk-3-1h02m05s.jpg');
  expect([0, 59.99, 60, 3725].map(clock)).toEqual(['0:00', '0:59', '1:00', '1:02:05']);
});

describe('pictures that look the same', () => {
  const plain = () => new Uint8ClampedArray(LOOK.width * LOOK.height * 4).fill(200);
  const paint = (count: number, by: number) => {
    const look = plain();
    for (let index = 0; index < count; index++) look[(index * 7 + 30) * 4] -= by;
    return look;
  };

  it('ignores compression noise and a moving mouse pointer', () => {
    expect(looksSame(plain(), paint(2000, 5))).toBe(true);
    expect(looksSame(plain(), paint(4, 90))).toBe(true);
  });

  it('notices one more line of text', () => {
    expect(looksSame(plain(), paint(12, 40))).toBe(false);
  });
});

describe('the overview', () => {
  const wide = { width: 1920, height: 1080 };

  it('is close to square and as wide as asked', () => {
    expect(planSheet(12, wide, null)).toMatchObject({ columns: 3 });
    expect(planSheet(12, { width: 1080, height: 1920 }, null).columns).toBe(6);
    const plan = planSheet(12, wide, 4);
    expect([plan.columns, plan.cell]).toEqual([4, { width: 600, height: 338 }]);
    expect(planSheet(2, wide, 5).columns).toBe(2);
  });

  it('never enlarges a picture or outgrows the canvas', () => {
    expect(planSheet(4, { width: 320, height: 180 }, 2).cell.width).toBe(320);
    for (const [count, columns] of [[300, 2], [300, 10], [300, null], [30, 2]] as const) {
      const { width, height } = planSheet(count, wide, columns);
      expect(width * height).toBeLessThanOrEqual(16_000_000);
      expect(Math.max(width, height)).toBeLessThanOrEqual(8000);
    }
  });

  it('fills rows from the left', () => {
    const plan = planSheet(7, wide, 3);
    expect(cellAt(plan, 0)).toEqual({ x: plan.gap, y: plan.gap });
    expect(cellAt(plan, 4)).toEqual({ x: plan.gap * 2 + plan.cell.width, y: plan.gap * 2 + plan.cell.height });
    expect(cellAt(plan, 6).y + plan.cell.height + plan.gap).toBe(plan.height);
  });
});
