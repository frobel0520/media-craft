import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { joinBytes, u16, u32 } from './png';
import { readPsd, removeWhite } from './psd';

const letters = (value: string) => [...new TextEncoder().encode(value)];
const f32 = (...values: number[]) => [...new Uint8Array(Float32Array.from(values).buffer)].map((_, at, all) => all[at - (at % 4) + 3 - (at % 4)]!);

interface Parts {
  width?: number;
  height?: number;
  channels?: number;
  depth?: number;
  mode?: number;
  colours?: number[];
  resources?: ReadonlyArray<[id: number, data: ArrayLike<number>]>;
  layers?: number[];
  /** 從壓縮方式開始。 */
  picture: number[];
  long?: boolean;
}

function psd({ width = 2, height = 1, channels = 3, depth = 8, mode = 3, colours = [], resources = [], layers = [], picture, long = false }: Parts): Blob {
  const listed = joinBytes(resources.map(([id, data]) => joinBytes([letters('8BIM'), u16(id), [0, 0], u32(data.length), data, data.length % 2 ? [0] : []])));
  return new Blob([joinBytes([
    letters('8BPS'), u16(long ? 2 : 1), [0, 0, 0, 0, 0, 0], u16(channels), u32(height, width), u16(depth, mode),
    u32(colours.length), colours, u32(listed.length), listed, long ? u32(0, layers.length) : u32(layers.length), layers, picture,
  ])]);
}
/** 圖層數；負的代表合併的畫面有透明度。 */
const layerCount = (count: number, long = false) => [...(long ? u32(0, 2) : u32(2)), ...u16(count & 65535), ...u32(0)];

const loadInks = async () => new Uint8Array(await readFile(new URL('../../node_modules/pdfjs-dist/iccs/CGATS001Compat-v2-micro.icc', import.meta.url)));
const noInks = async () => { throw new Error('not needed'); };
const pixelsOf = async (parts: Parts) => [...(await readPsd(psd(parts), noInks)).pixels];

describe('readPsd', () => {
  it('reads the merged picture, packed or not, in both kinds of files', async () => {
    const expected = [1, 3, 5, 255, 2, 4, 6, 255];
    expect(await pixelsOf({ picture: [0, 0, 1, 2, 3, 4, 5, 6] })).toEqual(expected);
    expect(await pixelsOf({ picture: [0, 1, ...u16(3, 3, 3), 1, 1, 2, 1, 3, 4, 1, 5, 6] })).toEqual(expected);
    expect(await pixelsOf({ long: true, picture: [0, 1, ...u32(3, 3, 3), 1, 1, 2, 1, 3, 4, 1, 5, 6] })).toEqual(expected);
    // 一段重複、一段照抄，中間有不必理會的 128。
    expect(await pixelsOf({ width: 5, channels: 1, mode: 1, picture: [0, 1, ...u16(6), 254, 7, 128, 1, 8, 9] })).toEqual([7, 7, 7, 8, 9].flatMap((value) => [value, value, value, 255]));
  });

  it('skips what comes before the picture, and says how far it is', async () => {
    const seen: number[] = [];
    const file = psd({ resources: [[1000, [1, 2, 3]], [1005, [4, 5]]], layers: layerCount(1), picture: [0, 0, 1, 2, 3, 4, 5, 6] });
    const { width, height, cmyk, profile, pixels } = await readPsd(file, noInks, (share) => seen.push(share));
    expect({ width, height, cmyk, profile, first: [...pixels.subarray(0, 4)] }).toEqual({ width: 2, height: 1, cmyk: false, profile: null, first: [1, 3, 5, 255] });
    expect(seen).toEqual([0.25, 0.5, 0.75]);
  });

  it('turns every depth into a byte', async () => {
    const gray = async (depth: number, data: number[], mode = 1) => (await pixelsOf({ depth, channels: 1, mode, picture: [0, 0, ...data] })).filter((_, at) => at % 4 === 0);
    expect(await gray(16, u16(65535, 32896))).toEqual([255, 128]);
    // 32 位元存的是光線的強度，中灰只有五分之一的光。
    expect(await gray(32, f32(0.2158605, 7))).toEqual([128, 255]);
    expect(await gray(1, [0b1000_0000], 0)).toEqual([0, 255]);
  });

  it('leaves out saved selections, and uses transparency when there is some', async () => {
    const picture = [0, 0, 255, 200, 255, 100, 255, 100, 0, 200];
    expect(await pixelsOf({ channels: 4, layers: layerCount(1), picture })).toEqual([255, 255, 255, 255, 200, 100, 100, 255]);
    expect(await pixelsOf({ channels: 4, picture })).toEqual([255, 255, 255, 255, 200, 100, 100, 255]);
    // 和白色混過，還原成原本的顏色。
    const clear = [255, 255, 255, 0, 185, 57, 57, 200];
    expect(await pixelsOf({ channels: 4, layers: layerCount(-1), picture })).toEqual(clear);
    expect(await pixelsOf({ long: true, channels: 4, layers: layerCount(-1, true), picture })).toEqual(clear);
    // 16 位元的圖層寫在後面的區塊；只有標記、沒有圖層也算。
    const block = (key: string, data: number[]) => [...u32(0), ...u32(0), ...letters('8BIM'), ...letters('Patt'), ...u32(2), 1, 1, 0, 0, ...letters('8BIM'), ...letters(key), ...u32(data.length), ...data];
    expect(await pixelsOf({ channels: 4, layers: block('Lr16', u16(65535)), picture })).toEqual(clear);
    expect(await pixelsOf({ channels: 4, layers: block('Lr16', u16(1)), picture })).toEqual([255, 255, 255, 255, 200, 100, 100, 255]);
    expect(await pixelsOf({ channels: 4, layers: block('Mtrn', []), picture })).toEqual(clear);
  });

  it('looks up colours by number', async () => {
    const colours = Array.from({ length: 768 }, (_, at) => at % 256);
    colours[256 + 9] = 77;
    expect(await pixelsOf({ channels: 1, mode: 2, colours, resources: [[1047, [0, 3]]], picture: [0, 0, 9, 3] })).toEqual([9, 77, 9, 255, 3, 3, 3, 0]);
  });

  it('converts inks and Lab', async () => {
    const cyan = [0, 0, 0, 255, 255, 255, 255, 255, 255, 255];
    const inks = await readPsd(psd({ channels: 4, mode: 4, picture: cyan }), loadInks);
    expect([inks.cmyk, [...inks.pixels]]).toEqual([true, [0, 174, 239, 255, 255, 255, 255, 255]]);
    const clear = await readPsd(psd({ channels: 5, mode: 4, layers: layerCount(-1), picture: [...cyan, 255, 0] }), loadInks);
    expect([...clear.pixels]).toEqual([0, 174, 239, 255, 255, 255, 255, 0]);
    // 最鮮豔的紅色，和白色。
    const [red, green, blue, , ...white] = await pixelsOf({ channels: 3, mode: 9, picture: [0, 0, 138, 255, 209, 128, 198, 128] });
    expect([red! > 251, green! < 4, blue! < 4, white]).toEqual([true, true, true, [255, 255, 255, 255]]);
  });

  it('keeps an RGB profile, and applies a gray one', async () => {
    const icc = (space: string, tag: number[]) => joinBytes([new Uint8Array(16), letters(space), new Uint8Array(16), letters('acsp'), new Uint8Array(88), u32(1), letters('kTRC'), u32(144, tag.length), tag]);
    const rgb = icc('RGB ', [0, 0]);
    expect((await readPsd(psd({ resources: [[1039, rgb]], picture: [0, 0, 1, 2, 3, 4, 5, 6] }), noInks)).profile).toEqual(rgb);
    // Gamma 1：數字就是光線的強度。
    const linear = icc('GRAY', [...letters('curv'), ...u32(0, 1), ...u16(256)]);
    expect((await pixelsOf({ channels: 1, mode: 1, resources: [[1039, linear]], picture: [0, 0, 55, 255] })).slice(0, 5)).toEqual([128, 128, 128, 255, 255]);
  });

  it.each<[string, Blob]>([
    ['unknown', new Blob(['not a picture at all, just a line of text'])],
    ['unknown', new Blob(['8B'])],
    ['damaged', psd({ picture: [0, 0] })],
    ['damaged', psd({ picture: [0, 0, 1, 2, 3, 4, 5, 6] }).slice(0, 32)],
    ['large', psd({ width: 20_000, height: 20_000, picture: [0, 0] })],
    ['packing', psd({ picture: [0, 2, 1, 2, 3, 4, 5, 6] })],
    ['colours', psd({ depth: 12, picture: [0, 0] })],
    ['colours', psd({ mode: 5, picture: [0, 0] })],
    ['layers', psd({ resources: [[1057, [0, 0, 0, 1, 0]]], picture: [0, 0, 1, 2, 3, 4, 5, 6] })],
  ])('says why it cannot be opened: %s', async (problem, file) => {
    await expect(readPsd(file, noInks)).rejects.toMatchObject({ problem });
  });
});

it('leaves colours alone that were not mixed with white', () => {
  const pixels = new Uint8ClampedArray([10, 20, 30, 100, 250, 250, 250, 100]);
  removeWhite(pixels);
  expect([...pixels]).toEqual([10, 20, 30, 100, 250, 250, 250, 100]);
});
