// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { annotationAt, boundsOf, contrastColor, handlesOf, layoutText, moveAnnotation, moveHandle, type Annotation } from './annotate';
import type { Box } from './crop-box';

// 量字寬時每個字都當成正方形。
vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
  { measureText: (text: string) => ({ width: text.length * 100 }) } as unknown as null,
);

const image = { width: 1000, height: 600 };
const base = { id: 1, color: '#ffffff', size: 50 };
const text = (patch: Partial<Extract<Annotation, { kind: 'text' }>> = {}) =>
  ({ ...base, kind: 'text', text: '自動備份', style: 'plain', at: { x: 500, y: 300 }, ...patch }) as Extract<Annotation, { kind: 'text' }>;
const arrow: Annotation = { ...base, size: 10, kind: 'arrow', from: { x: 100, y: 100 }, to: { x: 300, y: 200 } };
const box: Annotation = { ...base, size: 10, kind: 'box', box: { x: 400, y: 100, width: 200, height: 100 } };
const pen: Annotation = { ...base, size: 10, kind: 'pen', points: [{ x: 700, y: 400 }, { x: 750, y: 450 }, { x: 800, y: 400 }] };

const rounded = (area: Box) => Object.fromEntries(Object.entries(area).map(([key, value]) => [key, Math.round(value * 1000) / 1000]));

describe('text', () => {
  it('centres the text on its position and grows with each line', () => {
    expect(rounded(layoutText(text(), image).box)).toEqual({ x: 397.5, y: 268.75, width: 205, height: 62.5 });
    expect(rounded(layoutText(text({ text: '自動\n備份' }), image).box)).toEqual({ x: 447.5, y: 237.5, width: 105, height: 125 });
  });

  it('keeps long text inside the picture without forgetting the chosen size', () => {
    const long = text({ text: '長'.repeat(40), at: { x: 900, y: 10 } });
    const { fontSize, box: area } = layoutText(long, image);
    expect(fontSize).toBeLessThan(26);
    expect(rounded(area)).toMatchObject({ x: 0, y: 0, width: 1000 });
    expect(long.size).toBe(50);
  });

  it('changes the letter size when a corner is dragged', () => {
    const before = layoutText(text(), image).box;
    const bigger = moveHandle(text(), 3, { x: before.x + 410, y: before.y + 125 }, image);
    expect(bigger.size).toBeCloseTo(100);
    // 對角的位置不動。
    expect(boundsOf(bigger, image).x).toBeCloseTo(before.x);
    expect(boundsOf(bigger, image).y).toBeCloseTo(before.y);
  });
});

it('moves whole annotations, but never out of the picture', () => {
  expect(moveAnnotation(arrow, 50, 20, image)).toMatchObject({ from: { x: 150, y: 120 }, to: { x: 350, y: 220 } });
  expect(moveAnnotation(arrow, -500, 900, image)).toMatchObject({ from: { x: 0, y: 500 }, to: { x: 200, y: 600 } });
  expect(moveAnnotation(box, 900, 0, image)).toMatchObject({ box: { x: 800, y: 100, width: 200 } });
  expect(moveAnnotation(pen, 0, -1000, image)).toMatchObject({ points: [{ x: 700, y: 0 }, { x: 750, y: 50 }, { x: 800, y: 0 }] });
});

it('moves one end of an arrow or one corner of a box', () => {
  expect(moveHandle(arrow, 1, { x: 900, y: 50 }, image)).toMatchObject({ from: { x: 100, y: 100 }, to: { x: 900, y: 50 } });
  expect(moveHandle(box, 0, { x: 350, y: 50 }, image)).toMatchObject({ box: { x: 350, y: 50, width: 250, height: 150 } });
  expect(handlesOf(pen, image)).toEqual([]);
  expect(handlesOf(box, image).map(({ at }) => at)).toEqual([{ x: 400, y: 100 }, { x: 600, y: 100 }, { x: 400, y: 200 }, { x: 600, y: 200 }]);
});

it('finds what was pressed: the newest first, and only the edge of a box', () => {
  const items = [arrow, box, pen, text({ id: 4 }), { ...arrow, id: 5 }];
  const at = (x: number, y: number) => annotationAt(items, { x, y }, 8, image)?.id;
  expect(at(200, 150)).toBe(5);
  expect(at(500, 300)).toBe(4);
  expect(annotationAt([box], { x: 500, y: 150 }, 8, image)).toBeUndefined();
  expect(annotationAt([box], { x: 500, y: 110 }, 8, image)).toBe(box);
  expect(annotationAt([pen], { x: 775, y: 425 }, 8, image)).toBe(pen);
  expect(annotationAt([{ ...pen, points: [{ x: 50, y: 50 }] }], { x: 55, y: 50 }, 8, image)).toBeDefined();
  expect(at(950, 50)).toBeUndefined();
});

it('picks readable lettering for every preset colour', () => {
  expect(['#e5262b', '#1a73e8', '#1e9e4a', '#000000'].map(contrastColor)).toEqual(Array(4).fill('#ffffff'));
  expect(['#ffd60a', '#ffffff'].map(contrastColor)).toEqual(['#000000', '#000000']);
});
