import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Context2D } from './adjust-color';
import { DENOISE_MARGIN, denoiseArea, denoisePixels, measureNoise, noiseLevel, strengthOf } from './photo-noise';

beforeAll(() => {
  vi.stubGlobal('ImageData', class { data; constructor(public width: number, public height: number) { this.data = new Uint8ClampedArray(width * height * 4); } });
});

type Picture = Pick<ImageData, 'data' | 'width' | 'height'>;
/** 固定的亂數，平均 0、變異數 1。 */
function* gaussian(): Generator<number, never> {
  let seed = 7;
  const next = () => { seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0; return (seed + 1) / 4_294_967_297; };
  for (;;) yield Math.sqrt(-2 * Math.log(next())) * Math.cos(2 * Math.PI * next());
}
/** 平滑的底，加上一條銳利的直線。 */
const clean = (x: number, y: number) => (x > 150 && x < 156 ? [240, 235, 230] : [60 + x / 3, 90 + y / 4, 120]);
function picture(width: number, height: number, noise: (y: number) => number): Picture {
  const random = gaussian();
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    clean(x, y).forEach((value, c) => { data[(y * width + x) * 4 + c] = value + noise(y) * random.next().value; });
    data[(y * width + x) * 4 + 3] = 255;
  }
  return { data, width, height };
}
const contextOf = (image: Picture) => ({
  canvas: image,
  getImageData(left: number, top: number, width: number, height: number) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) data.set(image.data.subarray(((top + y) * image.width + left) * 4, ((top + y) * image.width + left + width) * 4), y * width * 4);
    return { data, width, height };
  },
}) as unknown as Context2D;
/** 和乾淨的圖片平均差多少。 */
function error({ data, width }: Picture, where: (x: number, y: number) => boolean = () => true): number {
  let [sum, count] = [0, 0];
  for (let at = 0; at < data.length / 4; at++) {
    const [x, y] = [at % width, Math.floor(at / width)];
    if (where(x, y)) clean(x, y).forEach((value, c) => { sum += (data[at * 4 + c]! - value) ** 2; count++; });
  }
  return Math.sqrt(sum / count);
}
const denoised = (image: Picture, denoise = 50) => {
  const copy = { ...image, data: image.data.slice() } as ImageData;
  denoisePixels(copy, measureNoise(contextOf(image)), strengthOf(denoise), 0);
  return copy;
};

describe('measureNoise', () => {
  it('finds how strong the noise is', () => {
    expect(noiseLevel(measureNoise(contextOf(picture(320, 320, () => 10))))).toBeCloseTo(10, -0.3);
    expect(noiseLevel(measureNoise(contextOf(picture(320, 320, () => 4))))).toBeCloseTo(4, -0.1);
    expect(noiseLevel(measureNoise(contextOf(picture(320, 320, () => 0))))).toBeLessThan(0.6);
  });

  it('treats pictures that are too small as clean', () => {
    const small = picture(40, 40, () => 10);
    expect(measureNoise(contextOf(small)).every((power) => power === 0)).toBe(true);
    expect(denoised(small).data).toEqual(small.data);
  });
});

describe('denoisePixels', () => {
  it('removes most of the noise and keeps a thin line sharp', () => {
    const noisy = picture(320, 320, () => 12);
    const result = denoised(noisy);
    expect(error(noisy)).toBeGreaterThan(11);
    expect(error(result)).toBeLessThan(3.5);
    const line = (x: number) => x > 145 && x < 161;
    expect(error(result, line)).toBeLessThan(6);
    // 清得越多，剩下的越少；調低就留下一部分。
    expect(error(denoised(noisy, 20))).toBeGreaterThan(error(result) + 1);
  });

  it('leaves a clean picture almost unchanged', () => {
    expect(error(denoised(picture(320, 320, () => 0)))).toBeLessThan(0.6);
  });

  it('gives the same pixels when only a part is done', () => {
    const noisy = picture(320, 480, () => 12);
    const context = contextOf(noisy);
    const noise = measureNoise(context);
    const whole = { ...noisy, data: noisy.data.slice() } as ImageData;
    denoisePixels(whole, noise, strengthOf(50), 0);
    const [x, y, width, height] = [131, 203, 90, 70];
    expect(denoiseArea(context, noise, 50, { x, y, width, height }).data).toEqual(contextOf(whole).getImageData(x, y, width, height).data);
    // 大圖分段處理也一樣。
    const strip = context.getImageData(0, 200 - DENOISE_MARGIN, 320, 280 + DENOISE_MARGIN);
    denoisePixels(strip, noise, strengthOf(50), 200 - DENOISE_MARGIN);
    expect(strip.data.slice(DENOISE_MARGIN * 320 * 4)).toEqual(whole.data.slice(200 * 320 * 4));
  });
});
