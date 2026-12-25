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

export interface ApngFrame {
  area: Box;
  delay: ApngTiming['delay'];
  /** 透明的地方留著原本的畫面；false 是整個範圍都換掉。 */
  blends: boolean;
  /** 壓縮好的像素。 */
  packed: Uint8Array;
}

/** 組成會動的 PNG。`colors` 是顏色表（RGBA），null 是每個像素直接存顏色。每一格畫完都留著，給下一格用。 */
export function animatedPng({ width, height }: Size, colors: Uint8Array | null, plays: number, frames: readonly ApngFrame[]): Uint8Array<ArrayBuffer> {
  const parts = [
    PNG_SIGNATURE,
    chunk('IHDR', [...u32(width, height), 8, colors ? 3 : 6, 0, 0, 0]),
    chunk('acTL', u32(frames.length, plays)),
    ...(colors ? paletteChunks(colors) : []),
  ];
  let sequence = 0;
  for (const [index, { area, delay, blends, packed }] of frames.entries()) {
    parts.push(chunk('fcTL', [...u32(sequence++, area.width, area.height, area.x, area.y), ...u16(...delay), 0, Number(blends)]));
    parts.push(index ? chunk('fdAT', joinBytes([u32(sequence++), packed])) : chunk('IDAT', packed));
  }
  return joinBytes([...parts, chunk('IEND', [])]);
}

/** 取出一個範圍的像素並壓縮。`bytes` 是一個像素幾個位元組：1 是第幾色，4 是 RGBA。 */
export function packArea(source: Uint8Array | Uint8ClampedArray, imageWidth: number, area: Box, bytes: 1 | 4): Promise<Uint8Array> {
  const stride = area.width * bytes;
  const pixels = new Uint8Array(stride * area.height);
  for (let y = 0; y < area.height; y++) {
    const from = ((area.y + y) * imageWidth + area.x) * bytes;
    pixels.set(source.subarray(from, from + stride), y * stride);
  }
  return deflate(bytes === 1 ? plainRows(pixels, stride) : filterRows(pixels, stride, 4));
}

/**
 * 把同樣大小的 RGBA 畫面做成會動的 PNG。`colors` 是整段共用幾種顏色，null 是保留所有顏色。
 * 每一格只存和前一格不同的範圍；不支援動畫的程式會顯示第一格。
 */
export async function encodeApng(
  frames: ReadonlyArray<Uint8ClampedArray<ArrayBuffer>>, size: Size, { delay, plays }: ApngTiming, colors: number | null = null, signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const table = colors === null ? null : buildColorTable(frames, colors);
  const words = (pixels: Uint8ClampedArray<ArrayBuffer>) => new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.length / 4);
  const parts: ApngFrame[] = [];
  for (const [index, frame] of frames.entries()) {
    signal?.throwIfAborted();
    const area = index ? changedArea(words(frames[index - 1]!), words(frame), size) : { x: 0, y: 0, width: size.width, height: size.height };
    parts.push({ area, delay, blends: false, packed: await (table ? packArea(table.apply(frame), size.width, area, 1) : packArea(frame, size.width, area, 4)) });
  }
  return animatedPng(size, table && table.colors, plays, parts);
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
