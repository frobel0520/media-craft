import { expect, it } from 'vitest';
import { planPaper, type PaperOptions } from './pdf-paper';

const A4 = { width: 595.28, height: 841.89 };
const plan = (page: { width: number; height: number }, patch: Partial<PaperOptions> = {}) =>
  planPaper(page, { width: 300, height: 200 }, { paper: 'a4', turn: 'each', enlarge: true, margin: 0, ...patch });

it('leaves pages that already fit', () => {
  expect(plan(A4)).toBeNull();
  expect(plan({ width: 842, height: 595 })).toBeNull();
  expect(plan(A4, { margin: 10 })).not.toBeNull();
  expect(plan(A4, { turn: 'landscape' })).not.toBeNull();
});

it('fits the page in the middle, following its own direction', () => {
  const wide = plan({ width: 400, height: 200 })!;
  expect(wide.sheet).toEqual({ width: 841.89, height: 595.28 });
  expect(wide.box.width).toBeCloseTo(841.89);
  expect(wide.box.y).toBeCloseTo((595.28 - 841.89 / 2) / 2);
  expect(plan({ width: 400, height: 200 }, { turn: 'portrait' })!.sheet).toEqual(A4);
  expect(plan({ width: 100, height: 100 }, { paper: 'first' })!.sheet).toEqual({ width: 200, height: 300 });
});

it('keeps small pages at their own size when asked, but still shrinks big ones', () => {
  expect(plan({ width: 200, height: 400 }, { enlarge: false })!.box).toEqual({ x: (595.28 - 200) / 2, y: (841.89 - 400) / 2, width: 200, height: 400 });
  const { box } = plan({ width: 1000, height: 2000 }, { enlarge: false, margin: 20 })!;
  expect(box.height).toBeCloseTo(801.89);
  expect(box.y).toBeCloseTo(20);
});
