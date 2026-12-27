import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { grayShades, inkColours, inksToRgb, profileKind } from './icc';
import { joinBytes, u16, u32 } from './png';

const letters = (value: string) => [...new TextEncoder().encode(value)];
const profile = (space: string, tags: ReadonlyArray<[name: string, data: number[]]>) => {
  let at = 132 + tags.length * 12;
  const list = tags.flatMap(([name, data]) => {
    const entry = [...letters(name), ...u32(at, data.length)];
    at += data.length;
    return entry;
  });
  return joinBytes([new Uint8Array(16), letters(space), letters('Lab '), new Uint8Array(12), letters('acsp'), new Uint8Array(88), u32(tags.length), list, ...tags.map(([, data]) => data)]);
};
const convert = (colours: Float32Array, ...inks: number[]) => {
  const pixels = new Uint8ClampedArray(inks);
  inksToRgb(pixels, colours);
  return [...pixels];
};

describe('print colours', () => {
  it('match what other programs show', async () => {
    const colours = inkColours(new Uint8Array(await readFile(new URL('../../node_modules/pdfjs-dist/iccs/CGATS001Compat-v2-micro.icc', import.meta.url))))!;
    // LittleCMS 用同一份描述檔算出來的。
    expect(convert(colours, 255, 0, 0, 0)).toEqual([0, 174, 239, 255]);
    expect(convert(colours, 0, 255, 0, 0)).toEqual([236, 0, 140, 255]);
    expect(convert(colours, 0, 0, 255, 0)).toEqual([255, 242, 0, 255]);
    expect(convert(colours, 0, 0, 0, 255)).toEqual([35, 31, 32, 255]);
    expect(convert(colours, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255)).toEqual([255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 255]);
  });

  it('come from a table with one byte per number too', () => {
    // 每種墨水兩格：只看黑色，從白到黑。
    const cells = Array.from({ length: 16 }, (_, at) => (at & 1 ? [0, 128, 128] : [255, 128, 128])).flat();
    const line = Array.from({ length: 256 }, (_, value) => value);
    const table = [...letters('mft1'), ...u32(0), 4, 3, 2, 0, ...new Array<number>(36).fill(0), ...Array.from({ length: 4 }, () => line).flat(), ...cells, ...Array.from({ length: 3 }, () => line).flat()];
    const colours = inkColours(profile('CMYK', [['A2B0', table]]))!;
    expect(convert(colours, 255, 255, 255, 0)).toEqual([255, 255, 255, 255]);
    expect(convert(colours, 0, 0, 0, 255)).toEqual([0, 0, 0, 255]);
    const [middle] = convert(colours, 0, 0, 0, 128);
    expect(Math.abs(middle! - 118)).toBeLessThan(3);
  });

  it('are not made up when the profile is of no use', () => {
    expect(inkColours(profile('RGB ', []))).toBeNull();
    expect(inkColours(profile('CMYK', []))).toBeNull();
    expect(inkColours(profile('CMYK', [['A2B0', [...letters('mft2'), ...new Array<number>(60).fill(0)]]]))).toBeNull();
    expect(inkColours(new Uint8Array(3))).toBeNull();
    expect(profileKind(new Uint8Array(200))).toBe('');
  });
});

describe('grayShades', () => {
  const shades = (...tag: number[]) => { const all = grayShades(profile('GRAY', [['kTRC', tag]])); return all && [all[0], all[55], all[255]]; };
  it('follows every kind of curve', () => {
    expect(shades(...letters('curv'), ...u32(0, 0))).toEqual([0, 128, 255]);
    expect(shades(...letters('curv'), ...u32(0, 1), ...u16(256))).toEqual([0, 128, 255]);
    expect(shades(...letters('curv'), ...u32(0, 3), ...u16(0, 0, 65535))).toEqual([0, 0, 255]);
    expect(shades(...letters('para'), ...u32(0), ...u16(0, 0), ...u32(65536))).toEqual([0, 128, 255]);
    // sRGB 的曲線：進去多少，出來就多少。
    const numbers = [2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045].map((value) => Math.round(value * 65536));
    expect(shades(...letters('para'), ...u32(0), ...u16(3, 0), ...u32(...numbers))).toEqual([0, 55, 255]);
  });
  it('gives nothing without one', () => {
    expect(grayShades(profile('GRAY', []))).toBeNull();
    expect(shades(...letters('curv'), ...u32(0, 9), 0, 0)).toBeNull();
    expect(shades(...letters('text'), ...u32(0, 0))).toBeNull();
  });
});
