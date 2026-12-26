import { describe, expect, it } from 'vitest';
import { A4_SHEETS, cellsOn, describeSheet, edgesOf, isRoll, orderLabels, placeOf, ROLL_SHEETS, sheetProblem } from './label-sheet';

const sheet = A4_SHEETS.find(({ columns, rows, width }) => columns === 3 && rows === 8 && width === 70)!;

describe('label sheets', () => {
  it('has presets that all fit on their paper, centred', () => {
    for (const one of [...A4_SHEETS, ...ROLL_SHEETS]) {
      expect(sheetProblem(one)).toBe('');
      expect(one.left).toBeGreaterThanOrEqual(0);
      expect(one.left * 2 + one.columns * one.width + (one.columns - 1) * one.gapX).toBeCloseTo(one.paper.width);
      expect(one.top * 2 + one.rows * one.height).toBeCloseTo(one.paper.height);
    }
    expect(describeSheet(sheet)).toBe('24 格，每格 70 × 37 公釐');
    expect(describeSheet(ROLL_SHEETS[0]!)).toBe('40 × 30 公釐');
    expect([isRoll(sheet), isRoll(ROLL_SHEETS[0]!)]).toEqual([false, true]);
  });

  it('says which way a custom sheet does not fit', () => {
    expect(sheetProblem({ ...sheet, width: 71 })).toBe('貼紙加起來比紙還寬，請改少一點或小一點');
    expect(sheetProblem({ ...sheet, columns: 4, rows: 9 })).toBe('貼紙加起來比紙還寬也比較高，請改少一點或小一點');
  });

  it('goes left to right, then down, then to the next page', () => {
    expect(placeOf(sheet, 0, 0)).toEqual({ page: 0, x: 0, y: 0.5 });
    expect(placeOf(sheet, 0, 4)).toEqual({ page: 0, x: 70, y: 37.5 });
    expect(placeOf(sheet, 20, 4)).toEqual({ page: 1, x: 0, y: 0.5 });
  });

  it('keeps the outer labels away from the edge the printer cannot reach', () => {
    expect(edgesOf(sheet)).toEqual({ x: 4.5, y: 4 });
    const inset = A4_SHEETS.find(({ rows }) => rows === 13)!;
    expect(edgesOf(inset).x).toBeCloseTo(1.272);
    // 標籤機可以印到邊。
    expect(edgesOf(ROLL_SHEETS[0]!).x).toBeCloseTo(1.8);
    expect(edgesOf(ROLL_SHEETS[0]!).y).toBeCloseTo(1.8);
  });

  it('prints each kind a number of times, or fills the last page', () => {
    const cells = cellsOn(sheet);
    expect(orderLabels(0, { copies: 3, fill: true, start: 0 }, cells)).toEqual([]);
    expect(orderLabels(2, { copies: 3, fill: false, start: 5 }, cells)).toEqual([0, 0, 0, 1, 1, 1]);
    expect(orderLabels(1, { copies: 1, fill: true, start: 4 }, cells)).toHaveLength(20);
    const many = orderLabels(5, { copies: 1, fill: true, start: 0 }, cells);
    expect(many).toHaveLength(24);
    expect([0, 1, 2, 3, 4].map((kind) => many.filter((one) => one === kind).length)).toEqual([5, 5, 5, 5, 4]);
    expect(orderLabels(30, { copies: 1, fill: true, start: 0 }, cells)).toHaveLength(48);
  });
});
