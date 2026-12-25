import { buildColorTable, exactColorTable, type ColorTable } from './color-table';
import type { Size } from './crop-box';
import { updateCrc } from './zip-blob';

export const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const encoder = new TextEncoder();
export const u32 = (...values: number[]) => values.flatMap((value) => [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]);
export const u16 = (...values: number[]) => values.flatMap((value) => [value >> 8, value & 255]);

export function joinBytes(parts: readonly ArrayLike<number>[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

export function pngChunk(type: string, data: ArrayLike<number>): Uint8Array {
  const body = joinBytes([encoder.encode(type), data]);
  return joinBytes([u32(data.length), body, u32((updateCrc(0xffffffff, body) ^ 0xffffffff) >>> 0)]);
}

export async function deflate(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined') throw new Error('這個瀏覽器版本太舊，請更新後再試');
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
}

/** 差值越接近 0 越好；255 其實是 -1。 */
const COSTS = Uint8Array.from({ length: 256 }, (_, value) => Math.min(value, 256 - value));

/** PNG 的列差值：每一列從五種算法裡選數字最小的，壓縮後才會小。`unit` 是一個像素幾個位元組。 */
export function filterRows(pixels: Uint8Array, stride: number, unit: number): Uint8Array<ArrayBuffer> {
  const rows = pixels.length / stride;
  const output = new Uint8Array(rows * (stride + 1));
  // 左邊補一個空白像素，第一個像素就不必另外處理。
  let [above, current] = [new Uint8Array(stride + unit), new Uint8Array(stride + unit)];
  const end = stride + unit;
  let [line, best] = [new Uint8Array(stride), new Uint8Array(stride)];
  for (let row = 0; row < rows; row++) {
    current.set(pixels.subarray(row * stride, (row + 1) * stride), unit);
    let [kind, least] = [0, Infinity];
    for (let filter = 0; filter < 5 && least > 0; filter++) {
      let sum = 0;
      if (filter === 0) {
        for (let at = unit; at < end; at++) sum += COSTS[(line[at - unit] = current[at]!)]!;
      } else if (filter === 1) {
        for (let at = unit; at < end; at++) sum += COSTS[(line[at - unit] = (current[at]! - current[at - unit]!) & 255)]!;
      } else if (filter === 2) {
        for (let at = unit; at < end; at++) sum += COSTS[(line[at - unit] = (current[at]! - above[at]!) & 255)]!;
      } else if (filter === 3) {
        for (let at = unit; at < end; at++) sum += COSTS[(line[at - unit] = (current[at]! - ((current[at - unit]! + above[at]!) >> 1)) & 255)]!;
      } else {
        for (let at = unit; at < end; at++) {
          const left = current[at - unit]!;
          const up = above[at]!;
          const corner = above[at - unit]!;
          const toLeft = Math.abs(up - corner);
          const toUp = Math.abs(left - corner);
          const toCorner = Math.abs(left + up - 2 * corner);
          const guess = toLeft <= toUp && toLeft <= toCorner ? left : toUp <= toCorner ? up : corner;
          sum += COSTS[(line[at - unit] = (current[at]! - guess) & 255)]!;
        }
      }
      if (sum < least) {
        [kind, least] = [filter, sum];
        [line, best] = [best, line];
      }
    }
    output[row * (stride + 1)] = kind;
    output.set(best, row * (stride + 1) + 1);
    [above, current] = [current, above];
  }
  return output;
}

/** 用編號的顏色彼此沒有大小關係，相減反而變亂，所以每一列照原樣存。 */
export function plainRows(pixels: Uint8Array, stride: number): Uint8Array<ArrayBuffer> {
  const rows = pixels.length / stride;
  const output = new Uint8Array(rows * (stride + 1));
  for (let row = 0; row < rows; row++) output.set(pixels.subarray(row * stride, (row + 1) * stride), row * (stride + 1) + 1);
  return output;
}

export function paletteChunks(colors: Uint8Array): Uint8Array[] {
  const count = colors.length / 4;
  const chunks = [pngChunk('PLTE', Uint8Array.from({ length: count * 3 }, (_, at) => colors[Math.floor(at / 3) * 4 + (at % 3)]!))];
  // 後面都不透明的可以省略。
  let clear = count;
  while (clear && colors[clear * 4 - 1] === 255) clear--;
  if (clear) chunks.push(pngChunk('tRNS', Uint8Array.from({ length: clear }, (_, index) => colors[index * 4 + 3]!)));
  return chunks;
}

/** 有透明的顏色排前面，後面不透明的就不必記。 */
function clearFirst({ colors, apply, dither }: ColorTable): ColorTable {
  const order = Array.from({ length: colors.length / 4 }, (_, index) => index).sort((a, b) => colors[a * 4 + 3]! - colors[b * 4 + 3]!);
  const moved = new Uint8Array(order.length);
  for (const [to, from] of order.entries()) moved[from] = to;
  const renumber = (indexes: Uint8Array) => indexes.map((index) => moved[index]!);
  return {
    colors: Uint8Array.from(order.flatMap((index) => [...colors.subarray(index * 4, index * 4 + 4)])),
    apply: (pixels) => renumber(apply(pixels)),
    dither: (pixels, width) => renumber(dither(pixels, width)),
  };
}

/** 顏色很少時，一個位元組放得下好幾個像素。 */
function pack(indexes: Uint8Array, { width, height }: Size, bits: number): { rows: Uint8Array; stride: number } {
  if (bits === 8) return { rows: indexes, stride: width };
  const stride = Math.ceil((width * bits) / 8);
  const rows = new Uint8Array(stride * height);
  for (let y = 0, from = 0; y < height; y++) {
    for (let x = 0; x < width; x++, from++) rows[y * stride + ((x * bits) >> 3)]! |= indexes[from]! << (8 - bits - ((x * bits) & 7));
  }
  return { rows, stride };
}

async function paletteFile(table: ColorTable, indexes: Uint8Array, size: Size): Promise<Uint8Array<ArrayBuffer>> {
  const count = table.colors.length / 4;
  const bits = count <= 2 ? 1 : count <= 4 ? 2 : count <= 16 ? 4 : 8;
  const { rows, stride } = pack(indexes, size, bits);
  return joinBytes([
    PNG_SIGNATURE, pngChunk('IHDR', [...u32(size.width, size.height), bits, 3, 0, 0, 0]), ...paletteChunks(table.colors),
    pngChunk('IDAT', await deflate(plainRows(rows, stride))), pngChunk('IEND', []),
  ]);
}

/** 減少到最多 `colors` 種顏色的 PNG，漸層用抖色避免出現一圈一圈的色帶。 */
export async function encodePalettePng(pixels: Uint8ClampedArray, size: Size, colors: number): Promise<Uint8Array<ArrayBuffer>> {
  const table = clearFirst(buildColorTable([pixels], colors));
  return paletteFile(table, table.dither(pixels, size.width), size);
}

/** 每個像素都不變的 PNG。顏色不超過 256 種時改用編號，不透明時不存透明度。 */
export async function encodeLosslessPng(pixels: Uint8ClampedArray, size: Size): Promise<Uint8Array<ArrayBuffer>> {
  const exact = exactColorTable([pixels], 256);
  if (exact) {
    const table = clearFirst(exact);
    return paletteFile(table, table.apply(pixels), size);
  }
  let opaque = true;
  for (let at = 3; at < pixels.length && opaque; at += 4) opaque = pixels[at] === 255;
  let [bytes, unit]: [Uint8Array, number] = [new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.length), 4];
  if (opaque) {
    [bytes, unit] = [new Uint8Array((pixels.length / 4) * 3), 3];
    for (let from = 0, to = 0; from < pixels.length; from += 4) {
      bytes[to++] = pixels[from]!;
      bytes[to++] = pixels[from + 1]!;
      bytes[to++] = pixels[from + 2]!;
    }
  }
  return joinBytes([
    PNG_SIGNATURE, pngChunk('IHDR', [...u32(size.width, size.height), 8, opaque ? 2 : 6, 0, 0, 0]),
    pngChunk('IDAT', await deflate(filterRows(bytes, size.width * unit, unit))), pngChunk('IEND', []),
  ]);
}
