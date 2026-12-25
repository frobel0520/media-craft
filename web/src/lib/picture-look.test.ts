import { expect, it } from 'vitest';
import { applyLook, describeLook, PLAIN_LOOK, sharpenPixels, vignettePixels, type PictureLook } from './picture-look';

/** 每個像素的灰階與透明度排成一張小圖。 */
const picture = (rows: number[][], alpha: (x: number) => number = () => 255) => {
  const width = rows[0]!.length;
  const data = new Uint8ClampedArray(rows.flat().flatMap((value, at) => [value, value, value, alpha(at % width)]));
  return { data, width, height: rows.length } as ImageData;
};
const gray = ({ data }: ImageData) => Array.from({ length: data.length / 4 }, (_, at) => data[at * 4]!);
const repeat = (row: number[], times = 9) => Array.from({ length: times }, () => row);

it('makes both sides of an edge stand out, and leaves flat areas and faint noise alone', () => {
  const edge = picture(repeat([80, 80, 80, 80, 160, 160, 160, 160]));
  sharpenPixels(edge, 50, 0.6);
  const row = gray(edge).slice(32, 40);
  expect(row[0]).toBe(80);
  expect(row[7]).toBe(160);
  expect(row[3]).toBeLessThan(72);
  expect(row[4]).toBeGreaterThan(168);
  const noise = picture(repeat([100, 102, 100, 102, 100, 102]));
  sharpenPixels(noise, 100, 0.6);
  expect(gray(noise)).toEqual(repeat([100, 102, 100, 102, 100, 102]).flat());
});

it('does not brighten the edge of a cut-out picture', () => {
  const cut = picture(repeat([0, 0, 0, 150, 150, 150, 150]), (x) => (x < 3 ? 0 : 255));
  sharpenPixels(cut, 100, 1);
  expect(gray(cut).slice(28, 35)).toEqual([0, 0, 0, 150, 150, 150, 150]);
});

it('darkens the corners, not the middle, wherever the strip is', () => {
  const whole = picture(repeat(Array(9).fill(200)));
  vignettePixels(whole, 100, 0, 9);
  const at = (x: number, y: number) => gray(whole)[y * 9 + x]!;
  expect(at(4, 4)).toBe(200);
  expect(at(0, 0)).toBeLessThan(90);
  expect([at(8, 0), at(0, 8), at(8, 8)]).toEqual(Array(3).fill(at(0, 0)));
  const lower = picture(repeat(Array(9).fill(200), 3));
  vignettePixels(lower, 100, 6, 9);
  expect(gray(lower)).toEqual(gray(whole).slice(54));
});

it('turns colours around before anything else, and does nothing for a plain look', () => {
  let read = 0;
  const strip = { data: new Uint8ClampedArray([255, 200, 0, 90]), width: 1, height: 1 };
  const ctx = { canvas: { width: 1, height: 1 }, getImageData: () => { read++; return strip; }, putImageData() {} } as unknown as CanvasRenderingContext2D;
  const look = (change: Partial<PictureLook>) => applyLook(ctx, { ...PLAIN_LOOK, ...change });
  look({});
  expect(read).toBe(0);
  look({ negative: true });
  expect([...strip.data]).toEqual([0, 55, 255, 90]);
  look({ negative: true, saturation: -100 });
  expect(strip.data[0]).toBe(strip.data[2]);
});

it('says everything that will change', () => {
  expect(describeLook(PLAIN_LOOK)).toBe('原色');
  expect(describeLook({ ...PLAIN_LOOK, negative: true, contrast: 5, sharpen: 40, vignette: 20 })).toBe('負片 · 對比 +5 · 銳利度 40 · 暗角 20');
});
