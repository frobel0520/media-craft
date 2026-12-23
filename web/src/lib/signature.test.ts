import { describe, expect, it } from 'vitest';
import { inkWidth, keepInk, strokeBounds } from './signature';

it('draws slow strokes thicker than fast ones, and changes gradually', () => {
  expect(inkWidth(undefined, 0, null)).toBeGreaterThan(inkWidth(undefined, 2, null));
  expect(inkWidth(undefined, 100, null)).toBeGreaterThan(1);
  const from = inkWidth(undefined, 0, null);
  expect(from - inkWidth(from, 100, null)).toBeLessThan(from - inkWidth(undefined, 100, null));
  // 有筆壓時用力就粗，和速度無關。
  expect(inkWidth(undefined, 5, 0.9)).toBeGreaterThan(inkWidth(undefined, 0, 0.2));
});

it('finds the area the strokes cover', () => {
  expect(strokeBounds([])).toBeNull();
  expect(strokeBounds([[{ x: 10, y: 20, width: 2 }], [{ x: 50, y: 30, width: 4 }]])).toEqual({ x: 5, y: 15, width: 52, height: 22 });
});

describe('keepInk', () => {
  const WIDTH = 160;
  const HEIGHT = 80;
  /** 左亮右暗的紙，中間一條橫線。 */
  function photo(ink: number[], line = true) {
    const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
    for (let y = 0; y < HEIGHT; y++) {
      for (let x = 0; x < WIDTH; x++) {
        const paper = 230 - (x / WIDTH) * 90;
        const inked = line && y >= 38 && y < 42 && x >= 30 && x < 130;
        data.set(inked ? [...ink, 255] : [paper, paper - 4, paper - 12, 255], (y * WIDTH + x) * 4);
      }
    }
    return { data, width: WIDTH, height: HEIGHT };
  }
  const at = ({ data }: { data: Uint8ClampedArray }, x: number, y: number) => [...data.subarray((y * WIDTH + x) * 4, (y * WIDTH + x) * 4 + 4)];

  it('removes unevenly lit paper and keeps the ink with its colour', () => {
    const picture = photo([30, 50, 140]);
    expect(keepInk(picture)).toEqual({ x: 26, y: 34, width: 108, height: 12 });
    for (const x of [5, 80, 155]) expect(at(picture, x, 10)[3]).toBe(0);
    for (const x of [40, 120]) {
      const [red, green, blue, alpha] = at(picture, x, 40);
      expect(alpha).toBeGreaterThan(230);
      expect(Math.abs(red - 30) + Math.abs(green - 50) + Math.abs(blue - 140)).toBeLessThan(40);
    }
  });

  it('does not leave pencil lines faint', () => {
    const picture = photo([118, 118, 118]);
    expect(keepInk(picture)).not.toBeNull();
    expect(at(picture, 60, 40)[3]).toBeGreaterThan(200);
    expect(at(picture, 60, 10)[3]).toBe(0);
  });

  it('says so when there is nothing written', () => {
    expect(keepInk(photo([0, 0, 0], false))).toBeNull();
  });
});
