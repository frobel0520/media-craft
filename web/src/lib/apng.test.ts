import { describe, expect, it } from 'vitest';
import { changedArea, encodeApng, encodeApngWithin } from './apng';
import { buildColorTable } from './color-table';
import { decodePng } from '../test/decode-png';

const size = { width: 24, height: 16 };
type Paint = (x: number, y: number) => readonly number[];
function paint(at: Paint) {
  const pixels = new Uint8ClampedArray(size.width * size.height * 4);
  for (let y = 0; y < size.height; y++) for (let x = 0; x < size.width; x++) pixels.set(at(x, y), (y * size.width + x) * 4);
  return pixels;
}
/** 半透明的漸層，加上一個會移動的方塊。 */
const frame = (step: number) => paint((x, y) => (x >= step && x < step + 4 && y > 3 && y < 9 ? [250, 20, 30, 255] : [x * 10, y * 15, 120, y < 2 ? 0 : 255 - x * 4]));

describe('encodeApng', () => {
  it('keeps every pixel of every frame', async () => {
    const frames = [0, 3, 6, 6, 9].map(frame);
    // 瀏覽器的 ImageData 用 getter 提供寬高，展開複製時會不見。
    const picture = { get width() { return size.width; }, get height() { return size.height; } };
    const { chunks, frames: decoded } = decodePng(await encodeApng(frames, Object.create(picture), { delay: [1, 5], plays: 4 }));
    expect(decoded).toEqual(frames);
    expect(chunks.map(({ type }) => type)).toEqual(['IHDR', 'acTL', 'fcTL', 'IDAT', 'fcTL', 'fdAT', 'fcTL', 'fdAT', 'fcTL', 'fdAT', 'fcTL', 'fdAT', 'IEND']);
    expect([...chunks[1]!.data]).toEqual([0, 0, 0, 5, 0, 0, 0, 4]);
    // 序號連續，每格 1/5 秒，畫完留著，直接換掉。
    const controls = chunks.filter(({ type }) => type === 'fcTL' || type === 'fdAT').map(({ data }) => new DataView(data.buffer, data.byteOffset).getUint32(0));
    expect(controls).toEqual([...controls.keys()]);
    expect([...chunks[2]!.data.subarray(20)]).toEqual([0, 1, 0, 5, 0, 0]);
  });

  it('stays close to the original with fewer colours', async () => {
    const frames = [0, 4, 8].map(frame);
    const full = await encodeApng(frames, size, { delay: [1, 5], plays: 1 });
    const { frames: decoded } = decodePng(await encodeApng(frames, size, { delay: [1, 5], plays: 1 }, 64));
    expect(full.length).toBeGreaterThan(0);
    let error = 0;
    for (const [index, pixels] of decoded.entries()) {
      for (let at = 0; at < pixels.length; at += 4) {
        const alpha = (value: Uint8ClampedArray) => value[at + 3]! / 255;
        for (let channel = 0; channel < 3; channel++) {
          error += Math.abs(pixels[at + channel]! * alpha(pixels) - frames[index]![at + channel]! * alpha(frames[index]!));
        }
      }
    }
    expect(error / (3 * 3 * size.width * size.height)).toBeLessThan(6);
  });

  it('uses fewer colours only when the file is too large', async () => {
    const wide = { width: 96, height: 64 };
    const frames = [0, 1, 2].map((step) => Uint8ClampedArray.from({ length: 96 * 64 * 4 }, (_, at) => (at % 4 === 3 ? 255 : ((at * 37) ^ (at >> 5)) + step * 9)));
    const timing = { delay: [1, 5], plays: 1 } as const;
    const full = await encodeApngWithin(frames, wide, timing, 1e6);
    expect(full.colors).toBeNull();
    const small = await encodeApngWithin(frames, wide, timing, full.bytes.length - 1);
    expect(small.colors).not.toBeNull();
    expect(small.bytes.length).toBeLessThan(full.bytes.length);
    await expect(encodeApngWithin(frames, wide, timing, 100)).rejects.toThrow('太複雜');
  });
});

it('finds the part that changed', () => {
  const words = (pixels: Uint8ClampedArray<ArrayBuffer>) => new Uint32Array(pixels.buffer);
  expect(changedArea(words(frame(0)), words(frame(0)), size)).toEqual({ x: 0, y: 0, width: 1, height: 1 });
  expect(changedArea(words(frame(2)), words(frame(5)), size)).toEqual({ x: 2, y: 4, width: 7, height: 5 });
});

describe('buildColorTable', () => {
  it('leaves a picture with few colours exactly as it is', () => {
    const flat = paint((x) => (x < 5 ? [9, 9, 9, 0] : x < 12 ? [200, 0, 0, 255] : [0, 0, 200, 128]));
    const { colors, apply } = buildColorTable([flat], 16);
    expect([...colors]).toEqual([0, 0, 0, 0, 200, 0, 0, 255, 0, 0, 200, 128]);
    expect([...apply(flat).subarray(0, 13)]).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 2]);
  });

  it('keeps a small bright spot and full transparency', () => {
    const { colors, apply } = buildColorTable([paint((x, y) => (x === 7 && y < 3 ? [255, 0, 255, 255] : y > 12 ? [0, 0, 0, 0] : [x * 3, x * 3 + y, y * 4, 255]))], 8);
    const pink = apply(new Uint8ClampedArray([255, 0, 255, 255, 0, 0, 0, 0]));
    expect([...colors.subarray(pink[0]! * 4, pink[0]! * 4 + 4)]).toEqual([255, 0, 255, 255]);
    expect(colors[pink[1]! * 4 + 3]).toBe(0);
    expect(colors.length).toBeLessThanOrEqual(32);
  });
});
