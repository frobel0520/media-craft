import { describe, expect, it } from 'vitest';
import { sketchMargin, sketchPixels, smooth, type Sketch } from './sketch';

const picture = (width: number, height: number, colorAt: (x: number, y: number) => number[]) => ({
  width, height, data: Uint8ClampedArray.from({ length: width * height * 4 }, (_, at) => colorAt((at >> 2) % width, Math.floor((at >> 2) / width))[at % 4] ?? 255),
}) as ImageData;
const draw = (image: ImageData, options: Partial<Sketch>) => {
  sketchPixels(image, { sketch: 'pencil', sketchDepth: 50, ...options }, 0, image.height);
  return image;
};
const at = ({ data, width }: ImageData, x: number, y: number) => [...data.slice((y * width + x) * 4, (y * width + x) * 4 + 4)];

describe('smooth', () => {
  it('keeps flat areas and spreads a point evenly without changing the total', () => {
    expect([...smooth(new Float32Array(30).fill(7), 6, 2)].every((value) => Math.abs(value - 7) < 1e-5)).toBe(true);
    const point = new Float32Array(41 * 41);
    point[20 * 41 + 20] = 1000;
    const spread = smooth(point, 41, 3);
    expect(spread.reduce((sum, value) => sum + value)).toBeCloseTo(1000, 1);
    expect(spread[20 * 41 + 15]).toBeCloseTo(spread[20 * 41 + 25]!, 4);
    expect(spread[15 * 41 + 20]).toBeCloseTo(spread[20 * 41 + 15]!, 4);
  });
});

describe('sketchPixels', () => {
  /** 左半邊深灰，右半邊淺灰。 */
  const halves = () => picture(200, 60, (x) => (x < 100 ? [90, 90, 90] : [220, 220, 220]));

  it('turns edges into lines and leaves flat areas as paper in a line drawing', () => {
    const image = draw(halves(), { sketch: 'line' });
    expect(at(image, 30, 30)).toEqual([255, 255, 255, 255]);
    expect(at(image, 170, 30)).toEqual([255, 255, 255, 255]);
    // 線在比較暗的那一邊。
    expect(at(image, 99, 30)[0]).toBeLessThan(170);
    expect(at(image, 101, 30)[0]).toBe(255);
  });

  it('shades dark areas with a pencil, and more so when it is stronger', () => {
    const tone = (depth: number) => {
      const { data } = draw(halves(), { sketchDepth: depth });
      const side = (from: number) => {
        let sum = 0;
        for (let y = 0; y < 60; y++) for (let x = from; x < from + 60; x++) sum += data[(y * 200 + x) * 4]!;
        return sum / 3600;
      };
      return [side(10), side(130)] as const;
    };
    const [dark, light] = tone(50);
    expect(dark).toBeLessThan(light - 40);
    expect(light).toBeGreaterThan(240);
    expect(tone(100)[0]).toBeLessThan(dark - 20);
    expect(tone(0)[0]).toBeGreaterThan(dark + 20);
  });

  it('keeps the hue with coloured pencils, and only then', () => {
    const red = () => picture(80, 80, () => [180, 40, 30]);
    const [r, g, b] = at(draw(red(), { sketch: 'color' }), 40, 40) as [number, number, number];
    expect(r).toBeGreaterThan(g + 60);
    expect(r).toBeGreaterThan(b + 60);
    const [pencil] = [at(draw(red(), {}), 40, 40)];
    expect(new Set(pencil!.slice(0, 3)).size).toBe(1);
  });

  it('keeps transparency, and does nothing when it is off', () => {
    const cut = picture(60, 60, (x) => (x < 30 ? [10, 20, 30, 0] : [10, 20, 30, 128]));
    draw(cut, {});
    expect(at(cut, 5, 5)).toEqual([10, 20, 30, 0]);
    expect(at(cut, 45, 30)[3]).toBe(128);
    const same = draw(halves(), { sketch: 'none' });
    expect(same.data).toEqual(halves().data);
  });

  it('draws the same strokes when the picture is done in parts', () => {
    const photo = (x: number, y: number) => [(x * 3) % 256, (y * 5) % 256, ((x * y) >> 3) % 256];
    const [width, height] = [120, 300];
    const whole = draw(picture(width, height, photo), { sketch: 'color' });
    const margin = sketchMargin(width, height);
    const [first, last] = [150 - margin, 200 + margin];
    const part = picture(width, last - first, (x, y) => photo(x, y + first));
    sketchPixels(part, { sketch: 'color', sketchDepth: 50 }, first, height);
    const row = (image: ImageData, y: number) => image.data.slice(y * width * 4, (y + 50) * width * 4);
    expect(row(part, margin)).toEqual(row(whole, 150));
  });
});
