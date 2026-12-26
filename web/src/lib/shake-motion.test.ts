import { expect, it } from 'vitest';
import { analysisSize, pyramidOf, ShakeWatcher, type Motion } from './shake-motion';

const SIZE = { width: 320, height: 180 };

/** 有大小花紋的場景，座標可以是小數。 */
const scene = (x: number, y: number) => 128 + 45 * Math.sin(x / 9 + 2 * Math.sin(y / 23)) + 40 * Math.sin(y / 7 + 2 * Math.cos(x / 31)) + 25 * Math.sin((x + y) / 4.3);
const other = (x: number, y: number) => 90 + 70 * Math.sin(x / 13 - y / 6) + 40 * Math.cos(y / 5 + x / 40);

/** 場景照 `motion` 移動之後的畫面；`person` 在中間自己動。 */
function picture({ x = 0, y = 0, angle = 0, zoom = 0 }: Partial<Motion>, options: { person?: number; light?: number; contrast?: number; from?: typeof scene } = {}) {
  const { width, height } = SIZE;
  const { person, light = 0, contrast = 1, from = scene } = options;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const [cos, sin, scale] = [Math.cos(angle), Math.sin(angle), Math.exp(zoom)];
  for (let row = 0, at = 0; row < height; row++) {
    for (let column = 0; column < width; column++, at += 4) {
      const [u, v] = [column + 0.5 - width / 2 - x * width, row + 0.5 - height / 2 - y * width];
      const isPerson = person !== undefined && Math.abs(column - 160 - person) < 70 && row > 40;
      const value = isPerson ? other(column - person, row) : from((cos * u + sin * v) / scale, (cos * v - sin * u) / scale);
      rgba.fill(value * contrast + light, at, at + 3);
      rgba[at + 3] = 255;
    }
  }
  return pyramidOf(rgba, SIZE);
}
const between = (before: Parameters<typeof picture>, after: Parameters<typeof picture>) => {
  const watcher = new ShakeWatcher();
  watcher.next(picture(...before));
  return watcher.next(picture(...after));
};
const pixels = ({ x, y }: Motion) => [x * SIZE.width, y * SIZE.width] as const;

it('measures how the whole picture moved, turned and grew', () => {
  const wanted = { x: 7.3 / 320, y: -4.6 / 320, angle: 0.02, zoom: 0.01 };
  const { motion, cut, seen } = between([{}], [wanted]);
  expect([cut, seen]).toEqual([false, true]);
  const [x, y] = pixels(motion);
  expect(Math.hypot(x - 7.3, y + 4.6)).toBeLessThan(0.1);
  expect(motion.angle).toBeCloseTo(0.02, 3);
  expect(motion.zoom).toBeCloseTo(0.01, 3);
});

it('reports nothing for the first picture and for a still one', () => {
  const watcher = new ShakeWatcher();
  expect(watcher.next(picture({}))).toEqual({ motion: { x: 0, y: 0, angle: 0, zoom: 0 }, cut: false, seen: true });
  const { motion, seen } = watcher.next(picture({}));
  expect(seen).toBe(true);
  expect(Math.hypot(...pixels(motion))).toBeLessThan(0.01);
});

it('follows the background, not a person who fills the middle', () => {
  const watcher = new ShakeWatcher();
  watcher.next(picture({}, { person: 0 }));
  let [x, person] = [0, 0];
  for (let index = 1; index < 6; index++) {
    [x, person] = [x + 2 / 320, person - 3];
    const [moved] = pixels(watcher.next(picture({ x }, { person })).motion);
    expect(moved).toBeCloseTo(2, 0);
  }
});

it('is not fooled by the exposure changing, and still works in the dark', () => {
  const brighter = between([{}, { contrast: 0.7 }], [{ x: 3 / 320 }, { contrast: 0.7, light: 25 }]);
  expect(pixels(brighter.motion)[0]).toBeCloseTo(3, 1);
  const dark = between([{}, { contrast: 0.08 }], [{ x: 3 / 320 }, { contrast: 0.08 }]);
  expect(dark.seen).toBe(true);
  expect(pixels(dark.motion)[0]).toBeCloseTo(3, 0);
});

it('notices a new scene, and says when there is nothing to see', () => {
  expect(between([{}], [{}, { from: other, light: 60 }])).toMatchObject({ cut: true, seen: false });
  expect(between([{}, { contrast: 0 }], [{}, { contrast: 0 }])).toMatchObject({ cut: false, seen: false, motion: { x: 0, y: 0 } });
});

it('looks at a small copy, whatever the size of the video', () => {
  expect(analysisSize({ width: 3840, height: 2160 })).toEqual({ width: 480, height: 270 });
  expect(analysisSize({ width: 1080, height: 1920 })).toEqual({ width: 270, height: 480 });
  expect(analysisSize({ width: 320, height: 240 })).toEqual({ width: 320, height: 240 });
});
