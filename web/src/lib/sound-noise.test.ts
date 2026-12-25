import { expect, it } from 'vitest';
import { measureNoise, removeNoise, type SoundPiece } from './sound-noise';

const RATE = 16_000;
const plane = (length: number, seed = 0) => Float32Array.from({ length }, (_, index) => Math.sin((index + seed) ** 2 * 0.7) * 0.05);
async function* from(pieces: SoundPiece[]) {
  yield* pieces;
}
const piece = (timestamp: number, length: number, sampleRate = RATE): SoundPiece => ({ planes: [plane(length, timestamp * RATE)], sampleRate, timestamp });
async function run(pieces: SoundPiece[]) {
  const noise = await measureNoise(from(pieces), 'normal', () => false);
  const out: SoundPiece[] = [];
  for await (const part of removeNoise(from(pieces), noise!)) out.push(part);
  return out;
}

it('keeps the timing, also across a gap, and turns steady noise down', async () => {
  const out = await run([piece(0.5, 16_000), piece(1.5, 16_000), piece(4, 8_000)]);
  const runs = [out.filter(({ timestamp }) => timestamp < 3), out.filter(({ timestamp }) => timestamp >= 3)];
  expect(runs.map((parts) => parts[0]!.timestamp)).toEqual([0.5, 4]);
  expect(runs.map((parts) => parts.reduce((sum, { planes }) => sum + planes[0]!.length, 0))).toEqual([32_000, 8_000]);
  let next = 0.5;
  for (const { planes, timestamp } of runs[0]!) {
    expect(timestamp).toBeCloseTo(next, 6);
    next += planes[0]!.length / RATE;
  }
  const loudest = (parts: SoundPiece[]) => parts.flatMap(({ planes }) => [...planes[0]!.subarray(2000)]).reduce((most, value) => Math.max(most, Math.abs(value)), 0);
  expect(loudest(runs[0]!)).toBeLessThan(0.03);
});

it('leaves sound of another kind alone, and stops when asked', async () => {
  const other = piece(1, 4_000, 8_000);
  const out = await run([piece(0, 16_000), other]);
  expect(out.at(-1)).toBe(other);
  expect(await measureNoise(from([other]), 'normal', () => true)).toBeNull();
  expect(await measureNoise(from([]), 'normal', () => false)).toBeNull();
});
