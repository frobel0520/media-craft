import { describe, expect, it } from 'vitest';
import { pickText, toRun } from './pdf-text-pick';

const line = (text: string, x: number, y: number) => toRun(text, { x, y, width: Array.from(text).length * 10, height: 12 }, () => 1);

it('shares the width between letters and leaves out the spaces around the text', () => {
  const run = toRun(' iWi ', { x: 100, y: 0, width: 60, height: 12 }, (letter) => ({ i: 1, W: 3 })[letter] ?? 0.5);
  expect(run.edges).toEqual([105, 115, 145, 155]);
  expect(run.box).toEqual({ x: 105, y: 0, width: 50, height: 12 });
});

describe('pickText', () => {
  const page = [line('第一行的文字', 50, 100), line('第二行的文字', 50, 120), line('第三行', 50, 140)];

  it('takes whole letters, whichever way the drag goes', () => {
    const wanted = [{ x: 60, y: 100, width: 30, height: 12 }];
    expect(pickText(page, { x: 62, y: 105 }, { x: 88, y: 108 })).toEqual(wanted);
    expect(pickText(page, { x: 88, y: 108 }, { x: 62, y: 105 })).toEqual(wanted);
    expect(pickText(page, { x: 61, y: 105 }, { x: 63, y: 105 })).toEqual([]);
  });

  it('covers the lines between the first and the last letter, one box each', () => {
    expect(pickText(page, { x: 81, y: 105 }, { x: 69, y: 146 })).toEqual([
      { x: 80, y: 100, width: 30, height: 12 }, { x: 50, y: 120, width: 60, height: 12 }, { x: 50, y: 140, width: 20, height: 12 },
    ]);
  });

  it('uses the nearest line when the press is beside or below the text', () => {
    expect(pickText(page, { x: 0, y: 137 }, { x: 500, y: 999 })).toEqual([{ x: 50, y: 140, width: 30, height: 12 }]);
    expect(pickText([], { x: 0, y: 0 }, { x: 9, y: 9 })).toEqual([]);
  });

  it('joins pieces of the same line, but not another column', () => {
    const pieces = [line('合約 ', 50, 100), line('Draft', 85, 101), line('右欄', 300, 100)];
    expect(pickText(pieces, { x: 0, y: 105 }, { x: 999, y: 105 })).toEqual([{ x: 50, y: 100, width: 85, height: 13 }, { x: 300, y: 100, width: 20, height: 12 }]);
  });
});
