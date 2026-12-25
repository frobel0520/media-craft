import { expect, it, vi } from 'vitest';
import { encodeAnimatedWebp, encodeWebpWithin, type EncodeStill } from './webp-anim';

const [width, height] = [8, 6];
/** `on` 是有顏色的格子。 */
function frame(...on: Array<[x: number, y: number]>): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (const [x, y] of on) data.set([200, 30, 30, 255], (y * width + x) * 4);
  return { width, height, data, colorSpace: 'srgb' } as ImageData;
}
/** 假的靜態 WebP：檔頭、要丟掉的資訊，再來是透明度與顏色。 */
function still(length: number, type = 'image/webp') {
  const part = (name: string, bytes: number[]) => [...new TextEncoder().encode(name), bytes.length, 0, 0, 0, ...bytes, ...(bytes.length % 2 ? [0] : [])];
  const content = [...new TextEncoder().encode('WEBP'), ...part('VP8X', Array(10).fill(0)), ...part('ALPH', [1, 2, 3]), ...part('VP8 ', Array(length).fill(7))];
  return new Blob([new Uint8Array([...new TextEncoder().encode('RIFF'), content.length, 0, 0, 0, ...content])], { type });
}
function chunksOf(file: Uint8Array, from = 12) {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const found: Array<{ type: string; data: Uint8Array }> = [];
  for (let at = from; at < file.length;) {
    const length = view.getUint32(at + 4, true);
    found.push({ type: String.fromCharCode(...file.subarray(at, at + 4)), data: file.subarray(at + 8, at + 8 + length) });
    at += 8 + length + (length % 2);
  }
  return found;
}
const three = (data: Uint8Array, at: number) => data[at]! | (data[at + 1]! << 8) | (data[at + 2]! << 16);

it('stores only what changed, starting at an even position', async () => {
  const encode = vi.fn<EncodeStill>(async () => still(5));
  const file = await encodeAnimatedWebp([frame([0, 0]), frame([0, 0], [5, 3], [6, 4]), frame([0, 0])], { seconds: 1, plays: 2 }, 0.8, undefined, encode);
  expect(String.fromCharCode(...file.subarray(0, 4), ...file.subarray(8, 12))).toBe('RIFFWEBP');
  expect(new DataView(file.buffer).getUint32(4, true)).toBe(file.length - 8);
  const [head, anim, ...frames] = chunksOf(file);
  expect([head!.type, head!.data[0], three(head!.data, 4), three(head!.data, 7)]).toEqual(['VP8X', 0x12, width - 1, height - 1]);
  expect([anim!.type, anim!.data[4]]).toEqual(['ANIM', 2]);
  expect(frames.map(({ type, data }) => [type, ...[0, 3, 6, 9, 12].map((at) => three(data, at)), data[15]])).toEqual([
    ['ANMF', 0, 0, 7, 5, 333, 2],
    // 變動的是 (5, 3) 到 (6, 4)，從 (4, 2) 取起。
    ['ANMF', 2, 1, 2, 2, 334, 2],
    ['ANMF', 2, 1, 2, 2, 333, 2],
  ]);
  expect(encode.mock.calls[1]![1]).toEqual({ x: 4, y: 2, width: 3, height: 3 });
  // 只留透明度與顏色。
  expect(chunksOf(frames[0]!.data, 16).map(({ type }) => type)).toEqual(['ALPH', 'VP8 ']);
});

it('lowers the quality until the file fits', async () => {
  const encode = vi.fn<EncodeStill>(async (_frame, _area, quality) => still(Math.round(quality * 200)));
  const file = await encodeWebpWithin([frame([0, 0]), frame([1, 1])], { seconds: 1, plays: 0 }, 330, undefined, encode);
  expect(file.length).toBeLessThanOrEqual(330);
  expect(new Set(encode.mock.calls.map(([, , quality]) => quality)).size).toBeGreaterThan(1);
  await expect(encodeWebpWithin([frame([0, 0])], { seconds: 1, plays: 0 }, 50, undefined, encode)).rejects.toThrow('檔案超過上限');
});

it('says so when the browser cannot write WebP', async () => {
  await expect(encodeAnimatedWebp([frame([0, 0])], { seconds: 1, plays: 0 }, 0.8, undefined, async () => still(5, 'image/png'))).rejects.toThrow('無法輸出 WebP');
});
