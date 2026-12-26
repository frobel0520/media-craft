import { describe, expect, it } from 'vitest';
import { isSame, likeness, LEAST_LIKENESS, lookAt, mayMatch, SIDE, type Look } from './photo-match';

/** 固定的亂數，每次都畫出一樣的圖。 */
function random(seed: number) {
  let now = seed;
  return () => { now = (now * 16807) % 2147483647; return now / 2147483647; };
}

/** 很多方塊的「照片」。`move` 是鏡頭移動幾格，`light` 是變亮多少，`noise` 是壓縮造成的誤差。 */
function scene(seed: number, { move = 0, turn = 0, light = 0, noise = 0, spot = false, width = 1600, height = 1200 } = {}): Look {
  const next = random(seed);
  const boxes = Array.from({ length: 60 }, () => ({ x: next() * 180 - 25, y: next() * 180 - 25, wide: 6 + next() * 34, tall: 6 + next() * 34, colour: [next() * 255, next() * 255, next() * 255] }));
  const other = random(seed + 999);
  const pixels = new Float32Array(SIDE * SIDE * 4);
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      const [fromX, fromY] = [x + move + turn * (y - 64), y + move / 2 - turn * (x - 64)];
      let colour = [120, 130, 140];
      for (const box of boxes) if (fromX >= box.x && fromX < box.x + box.wide && fromY >= box.y && fromY < box.y + box.tall) ({ colour } = box);
      if (spot && x >= 60 && x < 64 && y >= 60 && y < 64) colour = colour.map((value) => (value > 128 ? value - 60 : value + 60));
      for (let part = 0; part < 3; part++) pixels[(y * SIDE + x) * 4 + part] = Math.max(0, Math.min(255, colour[part]! * (1 + light) + (other() - 0.5) * noise));
    }
  }
  return lookAt(pixels, width, height);
}
const isLike = (a: Look, b: Look) => mayMatch(a, b) && likeness(a, b) >= LEAST_LIKENESS;

describe('the same picture', () => {
  it('is recognised after shrinking, compressing or brightening', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const photo = scene(seed);
      const small = scene(seed, { noise: 12, width: 640, height: 480 });
      expect(mayMatch(photo, small) && isSame(photo, small)).toBe(true);
      expect(isSame(photo, scene(seed, { light: -0.15 }))).toBe(true);
    }
  });

  it('is not claimed when one small spot differs, the camera moved, or the shape is different', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const photo = scene(seed);
      expect(isSame(photo, scene(seed, { spot: true }))).toBe(false);
      expect(isSame(photo, scene(seed, { move: 2 }))).toBe(false);
      expect(isSame(photo, scene(seed, { width: 1200, height: 1200 }))).toBe(false);
    }
  });

  it('handles pictures of one plain colour', () => {
    const plain = (value: number) => lookAt(new Array(SIDE * SIDE * 4).fill(value), 800, 600);
    expect(isSame(plain(255), plain(255))).toBe(true);
    expect(isSame(plain(0), plain(255))).toBe(false);
    expect(isSame(plain(255), scene(3, { width: 800, height: 600 }))).toBe(false);
    expect(likeness(plain(255), plain(255))).toBe(0);
  });
});

describe('similar pictures', () => {
  it('are found when the camera moved, tilted or something changed', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const photo = scene(seed);
      expect(isLike(photo, scene(seed, { move: 5 }))).toBe(true);
      expect(isLike(photo, scene(seed, { turn: 0.04, noise: 10 }))).toBe(true);
      expect(isLike(photo, scene(seed, { spot: true, light: 0.1 }))).toBe(true);
    }
  });

  it('are not found among different scenes', () => {
    const all = Array.from({ length: 24 }, (_, seed) => scene(seed + 1));
    for (const [index, a] of all.entries()) for (const b of all.slice(0, index)) expect(isLike(a, b)).toBe(false);
  });
});
