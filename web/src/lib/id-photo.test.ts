import { describe, expect, it } from 'vitest';
import { cmToPx, headOval, ID_SIZES, layoutSheet, MAX_CM, setJpegDpi } from './id-photo';

const pixels = (id: string) => {
  const { width, height } = ID_SIZES.find((size) => size.id === id)!;
  return { width: cmToPx(width), height: cmToPx(height) };
};

it('turns centimetres into pixels at print resolution', () => {
  expect(pixels('2in')).toEqual({ width: 413, height: 531 });
  expect(pixels('1in')).toEqual({ width: 331, height: 413 });
  expect(pixels('us')).toEqual({ width: 600, height: 600 });
});

describe('layoutSheet', () => {
  it.each([['2in', 8, 1800], ['1in', 12, 1200], ['us', 2, 1800], ['custom', 9, 1200]])('fits %s photos on 4 × 6 inch paper', (id, count, width) => {
    const sheet = layoutSheet(pixels(id));
    expect(sheet.spots).toHaveLength(count);
    expect(sheet.width).toBe(width);
  });

  it('keeps every photo away from the paper edge and from its neighbours', () => {
    const sizes = [...ID_SIZES.map(({ id }) => pixels(id)), { width: cmToPx(MAX_CM), height: cmToPx(MAX_CM) }, { width: cmToPx(1.5), height: cmToPx(MAX_CM) }];
    for (const photo of sizes) {
      const { width, height, spots } = layoutSheet(photo);
      for (const [index, a] of spots.entries()) {
        expect(Math.min(a.x, a.y, width - a.x - photo.width, height - a.y - photo.height)).toBeGreaterThanOrEqual(34);
        for (const b of spots.slice(index + 1)) {
          expect(Math.abs(a.x - b.x) >= photo.width + 23 || Math.abs(a.y - b.y) >= photo.height + 23).toBe(true);
        }
      }
    }
  });
});

it('draws the head guide inside the photo, at the size the rules ask for', () => {
  const [two] = ID_SIZES;
  expect(headOval(two).height * two.height).toBeCloseTo(3.4);
  for (const size of ID_SIZES) expect(headOval(size).top + headOval(size).height).toBeLessThan(0.9);
});

it('writes the print resolution into JPEG files and leaves anything else alone', () => {
  const jfif = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  expect([...setJpegDpi(jfif, 300).subarray(13, 18)]).toEqual([1, 1, 44, 1, 44]);
  expect(jfif[13]).toBe(0);
  const other = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  expect(setJpegDpi(other, 300)).toBe(other);
});
