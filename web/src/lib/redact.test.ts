import { describe, expect, it } from 'vitest';
import { boxBetween, coveredPixels, mosaicCell, pixelate, redactedName, type Redaction } from './redact';

const canvas = { width: 100, height: 80 };
const box = (x: number, y: number, width: number, height: number): Redaction =>
  ({ id: 1, fill: { kind: 'color', color: '#000000' }, shape: 'box', box: { x, y, width, height } });
const stroke = (radius: number, ...points: Array<[number, number]>): Redaction =>
  ({ id: 2, fill: { kind: 'mosaic', level: 'medium' }, shape: 'stroke', radius, points: points.map(([x, y]) => ({ x, y })) });

describe('the covered area', () => {
  it('grows outwards to whole pixels so no edge shows through', () => {
    expect(coveredPixels(box(10.4, 5.6, 20.2, 10.1), 1, canvas)).toEqual({ x: 10, y: 5, width: 21, height: 11 });
    expect(coveredPixels(box(11, 7, 3, 3), 0.5, canvas)).toEqual({ x: 5, y: 3, width: 2, height: 2 });
  });

  it('includes the brush size and stays inside the picture', () => {
    expect(coveredPixels(stroke(5, [2, 40], [50, 42]), 1, canvas)).toEqual({ x: 0, y: 35, width: 55, height: 12 });
    expect(coveredPixels(stroke(5, [200, 200]), 1, canvas)).toBeNull();
  });

  it('accepts a box pulled in any direction', () => {
    expect(boxBetween({ x: 30, y: 40 }, { x: 10, y: 60 })).toEqual({ x: 10, y: 40, width: 20, height: 20 });
  });
});

describe('mosaic', () => {
  it('uses a few large cells however large the area is, and never tiny ones', () => {
    expect(mosaicCell(box(0, 0, 900, 400), 'medium')).toBe(100);
    expect(mosaicCell(box(0, 0, 900, 400), 'coarse')).toBe(160);
    expect(mosaicCell(box(0, 0, 20, 20), 'fine')).toBe(8);
    // 沿著文字塗過去時，一行字的高度大約只有兩格。
    expect(mosaicCell(stroke(40, [0, 0]), 'medium')).toBe(40);
  });

  it('replaces each cell with its average, starting from the given corner', () => {
    const grey = [0, 10, 20, 30, 40, 50];
    const data = Uint8ClampedArray.from(grey.flatMap((value) => [value, value, value, 255]));
    pixelate(data, 6, 1, -1, 0, 3);
    expect([...data].filter((_, index) => index % 4 === 0)).toEqual([5, 5, 30, 30, 30, 50]);
  });

  it('ignores the colour of transparent pixels', () => {
    const data = Uint8ClampedArray.from([200, 0, 0, 255, 0, 0, 0, 0]);
    pixelate(data, 2, 1, 0, 0, 2);
    expect([...data.slice(0, 4)]).toEqual([200, 0, 0, 128]);
  });
});

it('names the file after the format it was saved in', () => {
  expect(redactedName('id.card.JPEG', 'image/jpeg')).toBe('id.card-redacted.jpg');
  expect(redactedName('a.webp', 'image/png')).toBe('a-redacted.png');
});
