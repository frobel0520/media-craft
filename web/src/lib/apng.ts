import { buildColorTable } from './color-table';
import type { Box, Size } from './crop-box';
import { updateCrc } from './zip-blob';

export interface ApngTiming {
  /** 每一格停留幾分之幾秒。 */
  delay: readonly [numerator: number, denominator: number];
  /** 播放幾次；0 是一直重複。 */
  plays: number;
}

const encoder = new TextEncoder();
const u32 = (...values: number[]) => values.flatMap((value) => [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]);
const u16 = (...values: number[]) => values.flatMap((value) => [value >> 8, value & 255]);

function join(parts: readonly ArrayLike<number>[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

function chunk(type: string, data: ArrayLike<number>): Uint8Array {
  const body = join([encoder.encode(type), data]);
  return join([u32(data.length), body, u32((updateCrc(0xffffffff, body) ^ 0xffffffff) >>> 0)]);
}

async function deflate(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined') throw new Error('這個瀏覽器版本太舊，請更新後再試');
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
}

/** 和前一格不同的範圍；完全一樣時仍要有一個像素，格數才不會變少。 */
export function changedArea(before: Uint32Array, after: Uint32Array, { width, height }: Size): Box {
  let [left, right, top, bottom] = [width, -1, -1, 0];
  for (let y = 0, at = 0; y < height; y++) {
    for (let x = 0; x < width; x++, at++) {
      if (before[at] === after[at]) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (top < 0) top = y;
      bottom = y;
    }
  }
  return top < 0 ? { x: 0, y: 0, width: 1, height: 1 } : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

/** PNG 的列差值：每一列從五種算法裡選數字最小的，壓縮後才會小。 */
function filterRows(pixels: Uint8Array, stride: number): Uint8Array<ArrayBuffer> {
  const rows = pixels.length / stride;
  const output = new Uint8Array(rows * (stride + 1));
  const [line, best] = [new Uint8Array(stride), new Uint8Array(stride)];
  for (let row = 0; row < rows; row++) {
    const [start, above] = [row * stride, (row - 1) * stride];
    let [kind, least] = [0, Infinity];
    for (let filter = 0; filter < 5 && least > 0; filter++) {
      let sum = 0;
      for (let at = 0; at < stride && sum < least; at++) {
        const left = at >= 4 ? pixels[start + at - 4]! : 0;
        const up = row ? pixels[above + at]! : 0;
        const corner = row && at >= 4 ? pixels[above + at - 4]! : 0;
        let guess = 0;
        if (filter === 1) guess = left;
        else if (filter === 2) guess = up;
        else if (filter === 3) guess = (left + up) >> 1;
        else if (filter === 4) {
          const [toLeft, toUp, toCorner] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
          guess = toLeft <= toUp && toLeft <= toCorner ? left : toUp <= toCorner ? up : corner;
        }
        const value = (pixels[start + at]! - guess) & 255;
        line[at] = value;
        sum += value < 128 ? value : 256 - value;
      }
      if (sum < least) {
        [kind, least] = [filter, sum];
        best.set(line);
      }
    }
    output[row * (stride + 1)] = kind;
    output.set(best, row * (stride + 1) + 1);
  }
  return output;
}

/**
 * 把同樣大小的 RGBA 畫面做成會動的 PNG。`colors` 是整段共用幾種顏色，null 是保留所有顏色。
 * 每一格只存和前一格不同的範圍；不支援動畫的程式會顯示第一格。
 */
export async function encodeApng(
  frames: ReadonlyArray<Uint8ClampedArray<ArrayBuffer>>, size: Size, { delay, plays }: ApngTiming, colors: number | null = null, signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const table = colors === null ? null : buildColorTable(frames, colors);
  const parts = [
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk('IHDR', [...u32(size.width, size.height), 8, table ? 3 : 6, 0, 0, 0]),
    chunk('acTL', u32(frames.length, plays)),
  ];
  if (table) {
    const entries = Array.from({ length: table.colors.length / 4 }, (_, index) => table.colors.subarray(index * 4, index * 4 + 4));
    parts.push(chunk('PLTE', entries.flatMap(([r, g, b]) => [r!, g!, b!])), chunk('tRNS', entries.map(([, , , a]) => a!)));
  }
  let sequence = 0;
  for (const [index, frame] of frames.entries()) {
    signal?.throwIfAborted();
    const words = (pixels: Uint8ClampedArray<ArrayBuffer>) => new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.length / 4);
    const area = index ? changedArea(words(frames[index - 1]!), words(frame), size) : { x: 0, y: 0, width: size.width, height: size.height };
    const [bytes, source] = table ? [1, table.apply(frame)] : [4, frame];
    const stride = area.width * bytes;
    const pixels = new Uint8Array(stride * area.height);
    for (let y = 0; y < area.height; y++) {
      const from = ((area.y + y) * size.width + area.x) * bytes;
      pixels.set(source.subarray(from, from + stride), y * stride);
    }
    // 用編號的顏色彼此沒有大小關係，相減反而變亂。
    const rows = table ? new Uint8Array((stride + 1) * area.height) : filterRows(pixels, stride);
    if (table) for (let y = 0; y < area.height; y++) rows.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
    const packed = await deflate(rows);
    // 直接換掉這個範圍（不混合），畫完留著給下一格用。
    parts.push(chunk('fcTL', [...u32(sequence++, area.width, area.height, area.x, area.y), ...u16(...delay), 0, 0]));
    parts.push(index ? chunk('fdAT', join([u32(sequence++), packed])) : chunk('IDAT', packed));
  }
  return join([...parts, chunk('IEND', [])]);
}

/** 依序減少顏色，直到檔案小於上限。`colors` 是最後用了幾色，null 是沒有減少。 */
export async function encodeApngWithin(
  frames: ReadonlyArray<Uint8ClampedArray<ArrayBuffer>>, size: Size, timing: ApngTiming, maxBytes: number, signal?: AbortSignal,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; colors: number | null }> {
  for (const colors of [null, 256, 128, 64, 32, 16]) {
    const bytes = await encodeApng(frames, size, timing, colors, signal);
    if (bytes.length <= maxBytes) return { bytes, colors };
  }
  throw new Error('畫面太複雜，檔案超過上限');
}
