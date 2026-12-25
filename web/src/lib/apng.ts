import { buildColorTable } from './color-table';
import type { Box, Size } from './crop-box';
import { deflate, filterRows, joinBytes, paletteChunks, plainRows, PNG_SIGNATURE, pngChunk as chunk, u16, u32 } from './png';

export interface ApngTiming {
  /** 每一格停留幾分之幾秒。 */
  delay: readonly [numerator: number, denominator: number];
  /** 播放幾次；0 是一直重複。 */
  plays: number;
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

/**
 * 把同樣大小的 RGBA 畫面做成會動的 PNG。`colors` 是整段共用幾種顏色，null 是保留所有顏色。
 * 每一格只存和前一格不同的範圍；不支援動畫的程式會顯示第一格。
 */
export async function encodeApng(
  frames: ReadonlyArray<Uint8ClampedArray<ArrayBuffer>>, size: Size, { delay, plays }: ApngTiming, colors: number | null = null, signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const table = colors === null ? null : buildColorTable(frames, colors);
  const parts = [
    PNG_SIGNATURE,
    chunk('IHDR', [...u32(size.width, size.height), 8, table ? 3 : 6, 0, 0, 0]),
    chunk('acTL', u32(frames.length, plays)),
  ];
  if (table) parts.push(...paletteChunks(table.colors));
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
    const rows = table ? plainRows(pixels, stride) : filterRows(pixels, stride, 4);
    const packed = await deflate(rows);
    // 直接換掉這個範圍（不混合），畫完留著給下一格用。
    parts.push(chunk('fcTL', [...u32(sequence++, area.width, area.height, area.x, area.y), ...u16(...delay), 0, 0]));
    parts.push(index ? chunk('fdAT', joinBytes([u32(sequence++), packed])) : chunk('IDAT', packed));
  }
  return joinBytes([...parts, chunk('IEND', [])]);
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
