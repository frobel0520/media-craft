import { describe, expect, it } from 'vitest';
import { countEdges, cutRows, gridArea, gridParts, partName, rowParts } from './image-split';

const image = { width: 1000, height: 701 };

describe('grid', () => {
  it('covers every pixel exactly once when nothing is cropped', () => {
    const grid = { columns: 3, rows: 7, ratio: null };
    const parts = gridParts(grid, gridArea(grid, image));
    expect(parts).toHaveLength(21);
    expect(parts.reduce((sum, { width, height }) => sum + width * height, 0)).toBe(1000 * 701);
    for (const [index, part] of parts.entries()) {
      const right = index % 3 === 2 ? 1000 : parts[index + 1]!.x;
      const bottom = index >= 18 ? 701 : parts[index + 3]!.y;
      expect([part.x + part.width, part.y + part.height]).toEqual([right, bottom]);
    }
  });

  it.each([1, 4 / 5, 3 / 4, 9 / 16, 4 / 3])('makes equal tiles inside the image for %f', (ratio) => {
    for (const [columns, rows] of [[3, 3], [3, 1], [1, 10], [10, 10], [2, 5]] as const) {
      const grid = { columns, rows, ratio };
      const parts = gridParts(grid, gridArea(grid, image, { x: 900, y: 500, width: 100, height: 100 }));
      const { width, height } = parts[0]!;
      expect(Math.abs(height - width / ratio)).toBeLessThan(1);
      expect(parts.every((part) => part.width === width && part.height === height)).toBe(true);
      expect(Math.max(...parts.map((part) => part.x + part.width))).toBeLessThanOrEqual(1000);
      expect(Math.max(...parts.map((part) => part.y + part.height))).toBeLessThanOrEqual(701);
    }
  });

  it('keeps the centre when the number of tiles changes', () => {
    const area = gridArea({ columns: 2, rows: 2, ratio: 1 }, { width: 2000, height: 1000 }, { x: 0, y: 0, width: 1000, height: 1000 });
    expect(area).toEqual({ x: 0, y: 0, width: 1000, height: 1000 });
  });
});

describe('long picture', () => {
  /** 每 40 列一行字：文字 24 列，行距 16 列；每 5 行多空一段。 */
  const edges = Array.from({ length: 4000 }, (_, y) => (y % 40 < 24 && Math.floor(y / 40) % 5 !== 4 ? 80 : 0));

  it('cuts evenly without edges', () => {
    expect(cutRows(1000, { by: 'count', count: 4 })).toEqual([250, 500, 750]);
    expect(cutRows(1000, { by: 'height', height: 400 })).toEqual([400, 800]);
    expect(cutRows(1000, { by: 'height', height: 1000 })).toEqual([]);
  });

  it('never cuts through text and prefers the wider gap', () => {
    for (const cut of cutRows(4000, { by: 'count', count: 7 }, edges)) {
      expect(edges[cut - 1]! + edges[cut]!).toBe(0);
      // 空一段的地方是每 200 列的 144–200。
      expect(cut % 200).toBeGreaterThan(143);
    }
  });

  it('never makes a part taller than asked', () => {
    const parts = rowParts(cutRows(4000, { by: 'height', height: 700 }, edges), { width: 500, height: 4000 });
    expect(Math.max(...parts.map(({ height }) => height))).toBeLessThanOrEqual(700);
    expect(parts.reduce((sum, { height }) => sum + height, 0)).toBe(4000);
    expect(parts.every(({ y }) => !y || edges[y - 1]! + edges[y]! === 0)).toBe(true);
  });

  it('always moves on when every row is busy', () => {
    const cuts = cutRows(5000, { by: 'height', height: 100 }, Array(5000).fill(300));
    expect(cuts.every((cut, index) => cut > (cuts[index - 1] ?? 0))).toBe(true);
    expect(5000 - cuts.at(-1)!).toBeLessThanOrEqual(100);
  });
});

it('counts sharp changes per row but not soft ones', () => {
  const row = (...light: number[]) => light.flatMap((value) => [value, value, value, 255]);
  expect(countEdges(new Uint8ClampedArray([...row(0, 255, 0, 0), ...row(100, 110, 120, 130), ...row(9, 9, 9, 99)]), 4)).toEqual([2, 0, 1]);
});

it('numbers the files so that they sort correctly', () => {
  expect(partName('旅行.JPG', 'image/jpeg', 0, 9)).toBe('旅行-1.jpg');
  expect(partName('chat.png', 'image/png', 8, 12)).toBe('chat-09.png');
});
