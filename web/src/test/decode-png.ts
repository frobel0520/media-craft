import { crc32, inflateSync } from 'node:zlib';
import { expect } from 'vitest';

function chunksOf(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: Array<{ type: string; data: Uint8Array }> = [];
  for (let at = 8; at < bytes.length;) {
    const length = view.getUint32(at);
    const body = bytes.subarray(at + 4, at + 8 + length);
    expect(view.getUint32(at + 8 + length)).toBe(crc32(body));
    chunks.push({ type: new TextDecoder().decode(body.subarray(0, 4)), data: body.subarray(4) });
    at += 12 + length;
  }
  return chunks;
}

/** 照規格還原 PNG 或 APNG 的每一格。 */
export function decodePng(bytes: Uint8Array) {
  const chunks = chunksOf(bytes);
  const header = chunks[0]!.data;
  const [width, height] = [0, 4].map((at) => new DataView(header.buffer, header.byteOffset).getUint32(at)) as [number, number];
  const [bits, kind] = [header[8]!, header[9]!];
  const plte = chunks.find(({ type }) => type === 'PLTE')?.data;
  const trns = chunks.find(({ type }) => type === 'tRNS')?.data;
  const canvas = new Uint8ClampedArray(width * height * 4);
  const frames: Uint8ClampedArray[] = [];
  let area = { width, height, x: 0, y: 0 };
  let blends = false;
  for (const { type, data } of chunks) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (type === 'fcTL') {
      area = { width: view.getUint32(4), height: view.getUint32(8), x: view.getUint32(12), y: view.getUint32(16) };
      blends = data[25] === 1;
    }
    if (type !== 'IDAT' && type !== 'fdAT') continue;
    const raw = inflateSync(type === 'fdAT' ? data.subarray(4) : data);
    const unit = { 2: 3, 3: 1, 6: 4 }[kind]!;
    const stride = Math.ceil((area.width * unit * bits) / 8);
    const rows = new Uint8Array(stride * area.height);
    for (let y = 0; y < area.height; y++) {
      const filter = raw[y * (stride + 1)]!;
      for (let at = 0; at < stride; at++) {
        const left = at >= unit ? rows[y * stride + at - unit]! : 0;
        const up = y ? rows[(y - 1) * stride + at]! : 0;
        const corner = y && at >= unit ? rows[(y - 1) * stride + at - unit]! : 0;
        const p = left + up - corner;
        const [pa, pb, pc] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        const guess = [0, left, up, (left + up) >> 1, pa <= pb && pa <= pc ? left : pb <= pc ? up : corner][filter]!;
        rows[y * stride + at] = raw[y * (stride + 1) + 1 + at]! + guess;
      }
      for (let x = 0; x < area.width; x++) {
        const color = rows.subarray(y * stride + x * unit, y * stride + (x + 1) * unit);
        const index = (rows[y * stride + ((x * bits) >> 3)]! >> (8 - bits - ((x * bits) & 7))) & ((1 << bits) - 1);
        const rgba = kind === 3 ? [...plte!.subarray(index * 3, index * 3 + 3), trns?.[index] ?? 255] : kind === 2 ? [...color, 255] : [...color];
        // 我們疊上去的像素不是全透明就是不透明。
        if (blends) expect([0, 255]).toContain(rgba[3]);
        if (!blends || rgba[3]) canvas.set(rgba, ((area.y + y) * width + area.x + x) * 4);
      }
    }
    frames.push(canvas.slice());
  }
  return { chunks, frames, bits, kind };
}
