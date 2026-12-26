import { describe, expect, it } from 'vitest';
import type { Box } from './crop-box';
import { compareLooks, shiftsBetween, type Pixels } from './page-look';

const [WIDTH, HEIGHT] = [320, 240];
type Paint = readonly [Box, readonly [number, number, number]];
const box = (x: number, y: number, width: number, height: number): Box => ({ x, y, width, height });
const BLACK = [0, 0, 0] as const;
function page(...paints: Paint[]): Pixels {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(255);
  for (const [{ x, y, width, height }, color] of paints) {
    for (let row = y; row < y + height; row++) for (let column = x; column < x + width; column++) data.set(color, (row * WIDTH + column) * 4);
  }
  return { width: WIDTH, height: HEIGHT, data };
}
const NONE = { old: [], new: [] };

describe('comparing how two pages look', () => {
  it('finds nothing on the same page, and what was added only on the side that has it', () => {
    const same = page([box(20, 20, 60, 10), BLACK]);
    expect(compareLooks(same, same, [], NONE)).toEqual({ old: [], new: [] });
    const stamped = page([box(20, 20, 60, 10), BLACK], [box(100, 70, 30, 30), [210, 30, 30]]);
    expect(compareLooks(same, stamped, [], NONE)).toEqual({ old: [], new: [box(100, 70, 30, 30)] });
  });

  it('sees another color, also when it is about as dark', () => {
    const [black, red] = [page([box(20, 20, 40, 12), BLACK]), page([box(20, 20, 40, 12), [200, 0, 0]])];
    expect(compareLooks(black, red, [], NONE)).toEqual({ old: [box(21, 21, 38, 10)], new: [box(20, 20, 40, 12)] });
  });

  it('follows lines that moved with the words next to them', () => {
    const words = Array.from({ length: 6 }, (_, index) => [box(20 + index * 12, 20, 10, 10), box(20 + index * 12, 50, 10, 10)] as const);
    const drawn = (y: number) => page(...Array.from({ length: 6 }, (_, index): Paint => [box(20 + index * 12, y, 10, 10), BLACK]), [box(15, y + 15, 90, 1), BLACK]);
    expect(compareLooks(drawn(20), drawn(50), words, NONE)).toEqual({ old: [], new: [] });
    expect(compareLooks(drawn(20), drawn(50), [], NONE).new).not.toEqual([]);
  });

  it('accepts a thin stroke that got lighter because it moved by half a pixel', () => {
    const words = [[box(20, 30, 40, 12), box(20, 40.5, 40, 12)]] as const;
    const [sharp, soft] = [page([box(20, 36, 40, 1), BLACK]), page([box(20, 46, 40, 2), [128, 128, 128]])];
    expect(compareLooks(sharp, soft, words, NONE)).toEqual({ old: [], new: [] });
  });

  it('skips what is already listed as changed text', () => {
    const fresh = page([box(40, 40, 20, 12), BLACK]);
    expect(compareLooks(page(), fresh, [], { old: [], new: [box(38, 38, 24, 16)] }).new).toEqual([]);
  });

  it('frames everything at once when there would be too many small pieces', () => {
    const dots = Array.from({ length: 48 }, (_, index): Paint => [box((index % 8) * 32, Math.floor(index / 8) * 32, 3, 3), BLACK]);
    expect(compareLooks(page(), page(...dots), [], NONE).new).toEqual([box(0, 0, 227, 163)]);
  });
});

it('puts the most common shift first and keeps what never moves', () => {
  const moved = (count: number, down: number) => Array.from({ length: count }, (_, index) => [box(index * 10, 0, 8, 8), box(index * 10, down, 8, 8)] as const);
  expect(shiftsBetween([...moved(5, 12), ...moved(9, 30)])).toEqual([[0, 30], [0, 12], [0, 0]]);
  expect(shiftsBetween([])).toEqual([[0, 0]]);
});
