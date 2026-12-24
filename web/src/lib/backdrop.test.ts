import { expect, it } from 'vitest';
import { blurBackdrop, blurGrid, placedBox, placementOf, placeOn, subjectBounds } from './backdrop';

function pixels(width: number, height: number, at: (x: number, y: number) => number[]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(at(x, y), (y * width + x) * 4);
  return { data, width, height };
}

it('finds the box around the subject and ignores faint leftovers', () => {
  const mask = pixels(10, 8, (x, y) => [0, 0, 0, x >= 3 && x <= 5 && y >= 2 && y <= 6 ? 255 : x === 9 ? 20 : 0]);
  expect(subjectBounds(mask)).toEqual({ x: 3, y: 2, width: 3, height: 5 });
  expect(subjectBounds(pixels(4, 4, () => [0, 0, 0, 0]))).toBeNull();
});

it('starts with the whole photo inside the new background, standing on its bottom edge', () => {
  expect(placeOn({ width: 300, height: 400 }, { width: 1600, height: 800 })).toEqual({ x: 500, y: 0, scale: 2 });
  expect(placeOn({ width: 400, height: 200 }, { width: 200, height: 400 })).toEqual({ x: 0, y: 300, scale: 0.5 });
});

it('turns a moved or resized box back into a position', () => {
  const bounds = { x: 100, y: 40, width: 50, height: 80 };
  const placement = { x: 12, y: -8, scale: 1.5 };
  expect(placedBox(bounds, placement)).toEqual({ x: 162, y: 52, width: 75, height: 120 });
  expect(placementOf(placedBox(bounds, placement), bounds)).toEqual(placement);
});

it('blurs a large photo on a small grid and keeps a small photo at its own size', () => {
  expect(blurGrid({ width: 2048, height: 1024 }, 100)).toEqual({ width: 150, height: 75, radius: 4 });
  expect(blurGrid({ width: 2048, height: 1024 }, 5)).toMatchObject({ width: 1024, height: 512 });
  expect(blurGrid({ width: 100, height: 80 }, 10)).toEqual({ width: 100, height: 80, radius: 1 });
});

it('blurs the background without smearing the subject into it', () => {
  // 左半綠、右半藍的背景，中間挖掉紅色的主體。
  const photo = pixels(60, 40, (x, y) => (Math.hypot(x - 30, y - 20) < 10 ? [255, 0, 0, 0] : x < 30 ? [0, 200, 0, 255] : [0, 0, 200, 255]));
  blurBackdrop(photo, 3);
  const at = (x: number, y: number) => [...photo.data.subarray((y * 60 + x) * 4, (y * 60 + x) * 4 + 4)];
  expect(at(2, 20)).toEqual([0, 200, 0, 255]);
  expect(at(18, 20)[0]).toBe(0);
  const [red, green, blue] = at(30, 4);
  expect(red).toBe(0);
  expect(green).toBeGreaterThan(70);
  expect(blue).toBeGreaterThan(70);
  // 主體後面也補滿，邊緣半透明的地方才不會透出黑色。
  expect(at(30, 20)[3]).toBe(255);
});

it('falls back to white when the whole photo is the subject', () => {
  const photo = pixels(4, 4, () => [10, 20, 30, 0]);
  blurBackdrop(photo, 1);
  expect([...photo.data.subarray(0, 4)]).toEqual([255, 255, 255, 255]);
});
