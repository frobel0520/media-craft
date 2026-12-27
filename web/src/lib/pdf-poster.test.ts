import { describe, expect, it } from 'vitest';
import { planPoster, posterDpi, tileName, type PosterOptions, type PosterPlan } from './pdf-poster';

const options: PosterOptions = { paper: 'a4', turn: 'auto', by: 'sheets', across: 2, width: 60, margin: 10, overlap: 10, guides: true };
const MM = 72 / 25.4;
const A4 = { width: 595.28, height: 841.89 };
const inMm = (points: number) => Math.round((points / MM) * 10) / 10;

/** 每一張印的範圍合起來要剛好蓋滿成品，而且不超過一張紙印得到的大小。 */
function expectCovered({ tiles, size, sheet, margin, overlap, columns, rows }: PosterPlan) {
  expect(tiles).toHaveLength(columns * rows);
  for (const { row, column, part } of tiles) {
    expect(part.width).toBeGreaterThan(0);
    expect(part.height).toBeGreaterThan(0);
    expect(part.width).toBeLessThanOrEqual(sheet.width - margin * 2 + 1e-6);
    expect(part.height).toBeLessThanOrEqual(sheet.height - margin * 2 + 1e-6);
    const [right, below] = [tiles.find((tile) => tile.row === row && tile.column === column + 1), tiles.find((tile) => tile.column === column && tile.row === row + 1)];
    if (right) expect(part.x + part.width - right.part.x).toBeCloseTo(overlap);
    else expect(part.x + part.width).toBeCloseTo(size.width);
    if (below) expect(part.y + part.height - below.part.y).toBeCloseTo(overlap);
    else expect(part.y + part.height).toBeCloseTo(size.height);
  }
}

describe('planPoster', () => {
  it('fills two sheets across, with the overlap counted once', () => {
    const plan = planPoster(A4, { ...options, turn: 'portrait' });
    // 一張印 190 公釐寬，兩張重疊 10 公釐。
    expect([inMm(plan.size.width), plan.columns, plan.rows]).toEqual([370, 2, 2]);
    expect(plan.size.height / plan.size.width).toBeCloseTo(A4.height / A4.width);
    expectCovered(plan);
  });

  it('shrinks a little rather than print a row for a sliver', () => {
    // 兩排印得到 544 公釐；這一頁放大後是 555 公釐，只多一點點。
    const plan = planPoster({ width: 200, height: 300 }, { ...options, turn: 'portrait' });
    expect([plan.columns, plan.rows, inMm(plan.size.height)]).toEqual([2, 2, 544]);
    expect(inMm(plan.size.width)).toBe(362.7);
    expectCovered(plan);
  });

  it('turns the paper when that wastes less of it', () => {
    const wide = planPoster({ width: 1600, height: 1000 }, { ...options, across: 2 });
    expect(wide.sheet.width).toBeGreaterThan(wide.sheet.height);
    expectCovered(wide);
    // 直的海報排兩張寬時用直的紙；照寬度排時，哪一種張數少就用哪一種。
    expect(planPoster({ width: 2400, height: 3000 }, options)).toMatchObject({ columns: 2, rows: 2, sheet: { width: 595.28 } });
    expect(planPoster({ width: 640, height: 1000 }, { ...options, by: 'width', width: 27 })).toMatchObject({ columns: 1, rows: 3, sheet: { width: 841.89 } });
  });

  it('makes the poster exactly as wide as asked, or leaves it at its own size', () => {
    const plan = planPoster({ width: 400, height: 300 }, { ...options, by: 'width', width: 100 });
    expect([inMm(plan.size.width), inMm(plan.size.height)]).toEqual([1000, 750]);
    expectCovered(plan);
    const a2 = planPoster({ width: 420 * MM, height: 594 * MM }, { ...options, by: 'actual', margin: 0, overlap: 0 });
    expect([inMm(a2.size.width), a2.tiles.length]).toEqual([420, 4]);
    expectCovered(a2);
    const small = planPoster({ width: 100, height: 100 }, { ...options, by: 'actual' });
    expect(small.tiles).toHaveLength(1);
  });

  it('refuses posters that need hundreds of sheets', () => {
    expect(() => planPoster({ width: 100, height: 3000 }, { ...options, across: 12 })).toThrow(/最多 400 張/);
  });
});

it('names the sheets by row and column, and knows how coarse a picture gets', () => {
  expect(planPoster(A4, { ...options, turn: 'portrait' }).tiles.map(tileName)).toEqual(['1-1', '1-2', '2-1', '2-2']);
  // 1000 像素的圖自己一頁是 750 點；放大成 750 點的兩倍時，每英寸 48 點。
  expect(posterDpi({ width: 750, height: 750 }, { size: { width: 1500, height: 1500 } })).toBe(48);
});
