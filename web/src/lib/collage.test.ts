import { describe, expect, it } from 'vitest';
import { layoutCollage, type CollageOptions } from './collage';

const base: CollageOptions = {
  layout: 'column', size: null, gap: 0, border: false, background: '#ffffff', columns: 2, cellRatio: 1, fit: 'cover',
};
const targets = (...args: Parameters<typeof layoutCollage>) => layoutCollage(...args).placements.map(({ target: { x, y, width, height } }) => [x, y, width, height]);

describe('layoutCollage', () => {
  it('stacks images at one width without stretching them', () => {
    const images = [{ width: 400, height: 300 }, { width: 200, height: 100 }];
    expect(layoutCollage(images, base)).toMatchObject({ width: 400, height: 500, reduced: false });
    expect(targets(images, base)).toEqual([[0, 0, 400, 300], [0, 300, 400, 200]]);
  });

  it('lines images up side by side with a gap and a border', () => {
    const images = [{ width: 400, height: 300 }, { width: 300, height: 600 }];
    const options: CollageOptions = { ...base, layout: 'row', size: 320, gap: 10, border: true };
    expect(layoutCollage(images, options)).toMatchObject({ width: 580, height: 320 });
    expect(targets(images, options)).toEqual([[10, 10, 400, 300], [420, 10, 150, 300]]);
  });

  it('leaves no seam between rounded edges', () => {
    const { placements, height } = layoutCollage(Array.from({ length: 9 }, () => ({ width: 1170, height: 777 })), { ...base, size: 1000 });
    placements.slice(1).forEach(({ target }, index) => {
      const above = placements[index].target;
      expect(target.y).toBe(above.y + above.height);
    });
    expect(placements[8].target.y + placements[8].target.height).toBe(height);
  });

  it('widens the last row of a grid so it has no hole', () => {
    const options: CollageOptions = { ...base, layout: 'grid', size: 610, gap: 10, columns: 3 };
    const images = Array.from({ length: 5 }, () => ({ width: 500, height: 500 }));
    const [first, , , fourth, fifth] = targets(images, options);
    expect(first[2]).toBeCloseTo(197, 0);
    expect(fourth[0]).toBe(0);
    expect(fourth[2]).toBe(300);
    expect(fifth[0] + fifth[2]).toBe(610);
  });

  it('crops from the middle to fill a cell, or fits the whole image inside it', () => {
    const images = [{ width: 400, height: 200 }, { width: 200, height: 200 }];
    const options: CollageOptions = { ...base, layout: 'grid', size: 400 };
    expect(layoutCollage(images, options).placements[0]).toEqual({
      source: { x: 100, y: 0, width: 200, height: 200 }, target: { x: 0, y: 0, width: 200, height: 200 },
    });
    expect(layoutCollage(images, { ...options, fit: 'contain' }).placements[0].target).toEqual({ x: 0, y: 50, width: 200, height: 100 });
  });

  it('cuts the repeated part and drops the gap at a joined seam', () => {
    const images = [{ width: 100, height: 200 }, { width: 100, height: 200 }, { width: 100, height: 200 }];
    const trims = [{ top: 0, bottom: 30 }, { top: 50, bottom: 0 }, { top: 0, bottom: 0 }];
    const collage = layoutCollage(images, { ...base, gap: 10 }, undefined, trims);
    expect(collage.placements.map(({ target }) => target.y)).toEqual([0, 170, 330]);
    expect(collage.placements[1].source).toEqual({ x: 0, y: 50, width: 100, height: 150 });
    expect(layoutCollage(images, { ...base, layout: 'row' }, undefined, trims).placements[1].source.y).toBe(0);
  });

  it('shrinks everything when the result would be too large', () => {
    const limits = { side: 1000, pixels: 200_000 };
    const collage = layoutCollage(Array.from({ length: 10 }, () => ({ width: 400, height: 400 })), { ...base, gap: 20 }, limits);
    expect(collage.reduced).toBe(true);
    expect(Math.max(collage.width, collage.height)).toBeLessThanOrEqual(1000);
    expect(collage.width * collage.height).toBeLessThanOrEqual(200_000);
    const { width, height } = collage.placements[0].target;
    expect(Math.abs(width - height)).toBeLessThanOrEqual(1);
  });
});
