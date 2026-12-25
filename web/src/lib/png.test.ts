import { describe, expect, it } from 'vitest';
import { decodePng } from '../test/decode-png';
import { encodeLosslessPng, encodePalettePng } from './png';

const size = { width: 75, height: 40 };
type Paint = (x: number, y: number) => readonly number[];
function paint(at: Paint) {
  const pixels = new Uint8ClampedArray(size.width * size.height * 4);
  for (let y = 0; y < size.height; y++) for (let x = 0; x < size.width; x++) pixels.set(at(x, y), (y * size.width + x) * 4);
  return pixels;
}
const gradient: Paint = (x, y) => [40 + x * 2, 60 + y * 4, 200 - x - y, 255];
const palette = (count: number): Paint => (x, y) => { const step = (x * 7 + y * 3) % count; return [step * 13, 255 - step * 9, step * 5, step ? 255 : 90]; };
const distinct = (pixels: Uint8ClampedArray) => new Set(new Uint32Array(pixels.buffer)).size;

describe('encodeLosslessPng', () => {
  it.each([
    ['opaque pictures without storing the transparency', gradient, 2, 8],
    ['pictures with a soft edge', ((x, y) => [...gradient(x, y).slice(0, 3), 1 + x * 3]) as Paint, 6, 8],
    ['2 colours in one bit', palette(2), 3, 1],
    ['4 colours in two bits', palette(4), 3, 2],
    ['11 colours in four bits', palette(11), 3, 4],
    ['200 colours in one byte', ((x, y) => { const step = (x + y * 75) % 200; return [step, 255 - step, 9, 255]; }) as Paint, 3, 8],
  ])('keeps every pixel of %s', async (_, at, kind, bits) => {
    const pixels = paint(at);
    const file = decodePng(await encodeLosslessPng(pixels, size));
    expect(file.frames).toEqual([pixels]);
    expect([file.kind, file.bits]).toEqual([kind, bits]);
  });

  it('only stores the transparency of the colours that need it', async () => {
    const { chunks } = decodePng(await encodeLosslessPng(paint(palette(11)), size));
    expect([...chunks.find(({ type }) => type === 'tRNS')!.data]).toEqual([90]);
    const opaque = decodePng(await encodeLosslessPng(paint((x) => [x % 9, 0, 0, 255]), size));
    expect(opaque.chunks.map(({ type }) => type)).toEqual(['IHDR', 'PLTE', 'IDAT', 'IEND']);
  });
});

describe('encodePalettePng', () => {
  it.each([[256, 2], [64, 4], [16, 8]])('stays close to a gradient with %i colours', async (colors, most) => {
    const pixels = paint(gradient);
    const result = decodePng(await encodePalettePng(pixels, size, colors)).frames[0]!;
    expect(distinct(result)).toBeLessThanOrEqual(colors);
    // 抖色後單一像素會差一點，但每一小塊的平均要和原圖一樣。
    for (let y = 0; y < size.height; y += 8) {
      for (let x = 0; x + 15 <= size.width; x += 15) {
        for (let channel = 0; channel < 3; channel++) {
          let off = 0;
          for (let row = y; row < y + 8; row++) for (let column = x; column < x + 15; column++) {
            const at = (row * size.width + column) * 4 + channel;
            off += result[at]! - pixels[at]!;
          }
          expect(Math.abs(off / 120)).toBeLessThan(most);
        }
      }
    }
  });

  it('leaves large plain areas exactly as they are', async () => {
    const inside = (x: number, y: number) => x > 20 && x < 55 && y > 10 && y < 30;
    const pixels = paint((x, y) => (inside(x, y) ? gradient(x, y) : y < 20 ? [245, 245, 247, 255] : [240, 242, 244, 255]));
    const result = decodePng(await encodePalettePng(pixels, size, 16)).frames[0]!;
    for (let y = 0; y < size.height; y++) for (let x = 0; x < size.width; x++) {
      const at = (y * size.width + x) * 4;
      if (!inside(x, y)) expect(result.slice(at, at + 4)).toEqual(pixels.slice(at, at + 4));
    }
  });

  it('keeps clear pixels clear and a soft shadow smooth', async () => {
    const pixels = paint((x, y) => (y < 5 ? [9, 9, 9, 0] : [x, 0, y, x * 3 + 20]));
    const result = decodePng(await encodePalettePng(pixels, size, 128)).frames[0]!;
    for (let at = 3; at < pixels.length; at += 4) {
      if (!pixels[at]) expect(result[at]).toBe(0);
      else expect(Math.abs(result[at]! - pixels[at]!)).toBeLessThan(12);
    }
  });
});
