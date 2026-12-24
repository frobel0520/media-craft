import { describe, expect, it } from 'vitest';
import { bookletSides, fitInside, planSheets, type SheetOptions } from './pdf-sheets';

const OPTIONS: SheetOptions = { way: 'flow', perSheet: 2, paper: 'a4', turn: 'auto', order: 'across', gap: 'none', border: false };
const A4 = { width: 595, height: 842 };
const SLIDE = { width: 960, height: 540 };
const plan = (first: typeof A4, options: Partial<SheetOptions> = {}, pages = [0, 1, 2, 3, 4]) => planSheets(pages, first, { ...OPTIONS, ...options });
/** 每一格在第幾欄第幾列。 */
const spots = ({ cells }: ReturnType<typeof plan>) => {
  const rank = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);
  const [lefts, tops] = [rank(cells.map(({ x }) => x)), rank(cells.map(({ y }) => y))];
  return cells.map(({ x, y }) => `${lefts.indexOf(x)},${tops.indexOf(y)}`).join(' ');
};

describe('planSheets', () => {
  it('picks the direction and grid that show every page as large as possible', () => {
    const shape = (first: typeof A4, perSheet: SheetOptions['perSheet']) => {
      const { sheet, cells } = plan(first, { perSheet });
      return [sheet.width > sheet.height ? '橫' : '直', new Set(cells.map(({ x }) => x)).size, new Set(cells.map(({ y }) => y)).size].join('');
    };
    expect(([2, 4, 6, 8, 9, 16] as const).map((count) => shape(A4, count))).toEqual(['橫21', '直22', '橫32', '橫42', '直33', '直44']);
    expect(([2, 4, 6, 8, 9, 16] as const).map((count) => shape(SLIDE, count))).toEqual(['直12', '橫22', '橫23', '直24', '橫33', '橫44']);
    expect(plan(A4, { turn: 'portrait' }).sheet).toEqual({ width: 595.28, height: 841.89 });
  });

  it('fills the last sheet with empty spaces', () => {
    expect(plan(A4).sheets).toEqual([[0, 1], [2, 3], [4, null]]);
    expect(plan(A4, { way: 'repeat' }, [3, 1]).sheets).toEqual([[3, 3], [1, 1]]);
  });

  it('orders the pages for both ways of reading', () => {
    expect(spots(plan(A4, { perSheet: 4 }))).toBe('0,0 1,0 0,1 1,1');
    expect(spots(plan(A4, { perSheet: 4, order: 'down' }))).toBe('0,0 0,1 1,0 1,1');
    expect(spots(plan(A4, { perSheet: 4, order: 'right' }))).toBe('1,0 0,0 1,1 0,1');
  });

  it('keeps the space at the edges and between pages', () => {
    const { sheet, cells: [a, b] } = plan(A4, { gap: 'small' });
    expect([a.x, a.y, b.x - a.x - a.width]).toEqual([11, 11, 11]);
    expect(b.x + b.width).toBeCloseTo(sheet.width - 11);
  });

  it('uses paper as large as the first page, and says when nothing fits', () => {
    expect(plan(SLIDE, { paper: 'same', perSheet: 4 }).sheet).toEqual(SLIDE);
    expect(() => plan({ width: 20, height: 20 }, { paper: 'same', gap: 'large' })).toThrow('頁面太小');
  });
});

describe('bookletSides', () => {
  it('puts pages in reading order once the paper is folded', () => {
    expect(bookletSides([1, 2, 3, 4, 5, 6, 7, 8])).toEqual([[8, 1], [2, 7], [6, 3], [4, 5]]);
    expect(bookletSides([1, 2, 3, 4, 5])).toEqual([[null, 1], [2, null], [null, 3], [4, 5]]);
    expect(bookletSides([1])).toEqual([[null, 1], [null, null]]);
  });

  it('always folds side by side, with the same margin on both halves', () => {
    const { sheet, cells: [left, right] } = plan(SLIDE, { way: 'booklet', gap: 'large', turn: 'portrait' });
    expect(sheet.width).toBeGreaterThan(sheet.height);
    expect([left.x, sheet.width / 2 - left.x - left.width, right.x - sheet.width / 2].map(Math.round)).toEqual([23, 23, 23]);
    expect(plan(A4, { way: 'booklet', order: 'right' }).cells[0].x).toBeGreaterThan(400);
  });
});

it('scales a page to fit and centres it', () => {
  expect(fitInside({ x: 10, y: 20, width: 100, height: 100 }, { width: 50, height: 25 })).toEqual({ x: 10, y: 45, width: 100, height: 50 });
});
