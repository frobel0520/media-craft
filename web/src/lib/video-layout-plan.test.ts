import { describe, expect, it } from 'vitest';
import { layoutBitrates, layoutFps, layoutProblem, layoutSeconds, placeInside, planLayout, type LayoutOptions } from './video-layout-plan';

const WIDE = { width: 1920, height: 1080 };
const TALL = { width: 1080, height: 1920 };
const options = (patch: Partial<LayoutOptions>): LayoutOptions => (
  { layout: 'columns', size: 'auto', fit: 'contain', gap: 0, corner: 'bottom-right', shape: 'square', insetPercent: 30, ...patch }
);
const boxes = (...args: Parameters<typeof planLayout>) => planLayout(...args).cells.map(({ x, y, width, height }) => [x, y, width, height]);

describe('planLayout', () => {
  it('keeps every picture whole when the size follows the videos', () => {
    const plan = planLayout([WIDE, TALL], options({}));
    // 一樣高；寬度照各自的比例，合起來不超過 1920。
    expect([plan.width, plan.height]).toEqual([1920, 820]);
    for (const [index, { width, height }] of plan.cells.entries()) {
      const { width: w, height: h } = [WIDE, TALL][index]!;
      expect(width / height).toBeCloseTo(w / h, 1);
    }
    expect(plan.cells[1]!.x).toBe(plan.cells[0]!.width);
    expect(plan.cells[1]!.x + plan.cells[1]!.width).toBe(1920);
  });

  it('does not enlarge small videos, and keeps the gap', () => {
    const small = { width: 640, height: 360 };
    expect(planLayout([small, small], options({ gap: 20 }))).toMatchObject({ width: 1300, height: 360 });
    expect(boxes([small, small], options({ gap: 20 }))).toEqual([[0, 0, 640, 360], [660, 0, 640, 360]]);
    expect(boxes([small, small], options({ gap: 20, layout: 'rows' }))).toEqual([[0, 0, 640, 360], [0, 380, 640, 360]]);
  });

  it('gives every video the same room in a chosen size', () => {
    expect(boxes([WIDE, WIDE], options({ layout: 'rows', size: 'portrait' }))).toEqual([[0, 0, 1080, 960], [0, 960, 1080, 960]]);
    expect(boxes([WIDE, TALL, WIDE], options({ size: '1080p', gap: 30 }))).toEqual([[0, 0, 620, 1080], [650, 0, 620, 1080], [1300, 0, 620, 1080]]);
  });

  it('puts two in a row in a grid and centres the odd one', () => {
    expect(planLayout([WIDE, WIDE, WIDE, WIDE], options({ layout: 'grid' }))).toMatchObject({ width: 1920, height: 1080 });
    expect(boxes([WIDE, WIDE, WIDE], options({ layout: 'grid', size: '1080p' }))).toEqual([[0, 0, 960, 540], [960, 0, 960, 540], [480, 540, 960, 540]]);
  });

  it('places the small picture in the chosen corner without going outside', () => {
    expect(boxes([WIDE, WIDE], options({ layout: 'inset' }))).toEqual([[0, 0, 1920, 1080], [1312, 724, 576, 324]]);
    expect(boxes([WIDE, WIDE], options({ layout: 'inset', corner: 'top-left' }))[1]).toEqual([32, 32, 576, 324]);
    // 直式的小畫面照高度縮，不會占滿整邊。
    expect(boxes([WIDE, TALL], options({ layout: 'inset' }))[1]).toEqual([1706, 724, 182, 324]);
    const circle = planLayout([TALL, WIDE], options({ layout: 'inset', shape: 'circle' })).cells[1]!;
    expect([circle.width, circle.height, circle.radius]).toEqual([324, 324, 162]);
  });

  it('always makes an even size', () => {
    for (const layout of ['columns', 'rows', 'grid', 'inset'] as const) {
      const { width, height } = planLayout([{ width: 853, height: 479 }, { width: 405, height: 721 }, { width: 333, height: 333 }].slice(0, layout === 'inset' ? 2 : 3), options({ layout, gap: 7 }));
      expect([width % 2, height % 2, Math.max(width, height) <= 1920]).toEqual([0, 0, true]);
    }
  });
});

it('fits a picture inside or fills the cell', () => {
  const cell = { x: 100, y: 0, width: 400, height: 400 };
  expect(placeInside(WIDE, cell, 'contain')).toEqual({ x: 100, y: 87.5, width: 400, height: 225 });
  expect(placeInside(TALL, cell, 'cover')).toMatchObject({ x: 100, width: 400 });
  expect(placeInside(TALL, cell, 'cover').height).toBeGreaterThan(400);
});

it('knows how many videos a layout needs and when it ends', () => {
  expect(layoutProblem('columns', 1)).toContain('再加入');
  expect(layoutProblem('inset', 4)).toBe('子母畫面只用兩部，請移除 2 部');
  expect(layoutProblem('grid', 4)).toBe('');
  expect((['longest', 'shortest', 'first'] as const).map((ending) => layoutSeconds([5, 9, 3], ending))).toEqual([9, 3, 5]);
});

it('follows the smoothest video, with the exact common rates', () => {
  expect(layoutFps([24.01, 29.98])).toBeCloseTo(29.97, 2);
  expect(layoutFps([120, 30])).toBe(60);
  expect(layoutFps([17.3])).toBe(17.3);
  expect(layoutFps([4])).toBe(10);
});

it('does not spend more than the sources are worth', () => {
  const low = layoutBitrates(WIDE, 30, [{ bytes: 1_000_000, durationSec: 8 }, { bytes: 500_000, durationSec: 4 }], 'high');
  expect(low.videoBitsPerSecond).toBe(3_000_000);
  expect(layoutBitrates(WIDE, 30, [{ bytes: 1e9, durationSec: 8 }], 'high').videoBitsPerSecond).toBe(Math.round(1920 * 1080 * 30 * 0.15));
  expect(layoutBitrates(WIDE, 30, [{ bytes: 1000, durationSec: 8 }], 'high').videoBitsPerSecond).toBe(Math.round(1920 * 1080 * 30 * 0.03));
});
