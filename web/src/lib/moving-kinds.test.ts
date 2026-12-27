import { expect, it } from 'vitest';
import { animatedPng } from './apng';
import { moves } from './moving-kinds';
import { joinBytes, PNG_SIGNATURE, pngChunk } from './png';
import { animatedWebp, webpChunk, webpFile, webpHeader } from './webp-anim';

it('tells an animation from a still picture', async () => {
  const size = { width: 4, height: 2 };
  const still = (type: string, ...chunks: Uint8Array[]) => new Blob([joinBytes([PNG_SIGNATURE, pngChunk(type, new Uint8Array(13)), ...chunks, pngChunk('IDAT', [1]), pngChunk('IEND', [])])]);
  const frame = { area: { x: 0, y: 0, ...size }, delay: [0, 1000] as const, blends: false, packed: new Uint8Array(4) };
  const picture = webpChunk('VP8L', new Uint8Array(5));
  expect(await Promise.all([
    animatedWebp(size, 0, [{ area: frame.area, ms: 50, blends: false, picture }]),
    webpFile([webpHeader(0x10, size), picture]),
    webpFile([picture]),
    animatedPng(size, null, 0, [frame, frame]),
    joinBytes([PNG_SIGNATURE, pngChunk('IHDR', new Uint8Array(13)), pngChunk('iCCP', new Uint8Array(3000)), pngChunk('acTL', new Uint8Array(8)), pngChunk('IDAT', [1])]),
    // 畫面資料之後才出現的，不是動畫。
    joinBytes([PNG_SIGNATURE, pngChunk('IHDR', new Uint8Array(13)), pngChunk('IDAT', [1]), pngChunk('acTL', new Uint8Array(8))]),
    new Uint8Array(0),
    new TextEncoder().encode('GIF89a'),
  ].map((bytes) => moves(new Blob([bytes]))))).toEqual([true, false, false, true, true, false, false, false]);
  expect(await moves(still('IHDR'))).toBe(false);
});
