import { describe, expect, it } from 'vitest';
import { WHOLE_PHOTO, type Corners, type Pixels } from './scan-detect';
import { cleanPage, flatSize, flatten, moveCorner, paperRatio, scanPageSize, turnCorners } from './scan-flatten';

/** 用已知的鏡頭拍一張 `width` × 1 的紙，回傳它在照片裡的四個角。 */
function shoot(width: number, tilt: number, turn: number, photo: { width: number; height: number }): Corners {
  const focal = 0.8 * Math.max(photo.width, photo.height);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => {
    const [x, y] = [(u * width) / 2, v / 2];
    const [x2, z2] = [x * Math.cos(turn), -x * Math.sin(turn)];
    const [y3, z3] = [y * Math.cos(tilt) - z2 * Math.sin(tilt), y * Math.sin(tilt) + z2 * Math.cos(tilt)];
    const depth = z3 + 1.7;
    return { x: ((x2 / depth) * focal) / photo.width + 0.5, y: ((y3 / depth) * focal) / photo.height + 0.5 };
  }) as unknown as Corners;
}

const PHOTO = { width: 3000, height: 4000 };

describe('paper shape', () => {
  it.each([
    ['A4', 1 / Math.SQRT2, 0.5, 0.35], ['A4 橫放', Math.SQRT2 / 1.5, 0.4, -0.3], ['Letter', 8.5 / 11, -0.45, 0.3], ['正方形', 1, 0.5, 0.4],
  ])('recovers the real shape of %s from a slanted photo', (_, ratio, tilt, turn) => {
    expect(paperRatio(shoot(ratio, tilt, turn, PHOTO), PHOTO)).toBeCloseTo(ratio, 2);
  });

  it('keeps the shape of a photo taken from straight above', () => {
    expect(paperRatio(WHOLE_PHOTO, PHOTO)).toBeCloseTo(0.75, 5);
  });

  it('snaps to A4, follows a chosen paper and never exceeds the detail in the photo', () => {
    const near = shoot(0.72, 0.4, 0.3, PHOTO);
    expect(flatSize(near, PHOTO, 'auto', 1414)).toEqual({ width: 1000, height: 1414 });
    expect(flatSize(shoot(0.8, 0.4, 0.3, PHOTO), PHOTO, 'a4', 1414)).toEqual({ width: 1000, height: 1414 });
    expect(flatSize(turnCorners(near, 1), PHOTO, 'card', 856)).toEqual({ width: 856, height: 540 });
    const small = [{ x: 0.4, y: 0.4 }, { x: 0.6, y: 0.4 }, { x: 0.6, y: 0.6 }, { x: 0.4, y: 0.6 }] as const;
    expect(flatSize(small, PHOTO, 'auto', 3508)).toEqual({ width: 600, height: 800 });
  });

  it('sizes PDF pages to fit A4, and cards to their real size', () => {
    const a4 = scanPageSize({ width: 1000, height: 1414 }, 'auto');
    expect([Math.round(a4.width), Math.round(a4.height)]).toEqual([595, 842]);
    expect(scanPageSize({ width: 1100, height: 850 }, 'auto').height).toBeCloseTo(595.28, 2);
    const card = scanPageSize({ width: 856, height: 540 }, 'card');
    expect((card.width / 72) * 25.4).toBeCloseTo(85.6, 5);
    expect((card.height / 72) * 25.4).toBeCloseTo(54, 1);
  });
});

/** 四個角分別是紅、綠、藍、白。 */
const QUARTERS: Pixels = (() => {
  const data = new Uint8ClampedArray(40 * 40 * 4);
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) data.set(y < 20 ? (x < 20 ? [255, 0, 0, 255] : [0, 255, 0, 255]) : x < 20 ? [255, 255, 255, 255] : [0, 0, 255, 255], (y * 40 + x) * 4);
  return { data, width: 40, height: 40 };
})();
const at = ({ data, width }: Pixels, x: number, y: number) => [...data.slice((y * width + x) * 4, (y * width + x) * 4 + 3)];

describe('corners', () => {
  it('turns the result clockwise without touching pixels twice', () => {
    const upright = flatten(QUARTERS, WHOLE_PHOTO, { width: 20, height: 20 });
    expect([at(upright, 2, 2), at(upright, 17, 2), at(upright, 17, 17)]).toEqual([[255, 0, 0], [0, 255, 0], [0, 0, 255]]);
    const turned = flatten(QUARTERS, turnCorners(WHOLE_PHOTO, 1), { width: 20, height: 20 });
    expect([at(turned, 2, 2), at(turned, 17, 2), at(turned, 17, 17)]).toEqual([[255, 255, 255], [255, 0, 0], [0, 255, 0]]);
    expect(turnCorners(WHOLE_PHOTO, 4)).toEqual(WHOLE_PHOTO);
  });

  it('keeps corners in the photo and refuses to fold the shape', () => {
    expect(moveCorner(WHOLE_PHOTO, 0, { x: -0.5, y: 0.2 })[0]).toEqual({ x: 0, y: 0.2 });
    expect(moveCorner(WHOLE_PHOTO, 0, { x: 0.9, y: 0.9 })).toBe(WHOLE_PHOTO);
  });
});

describe('cleanPage', () => {
  const SIDE = 288;
  const ink = (x: number, y: number) => x % 24 < 4 && y % 16 < 8;
  /** 泛黃、越右邊越暗，右下角還有影子的紙。 */
  const page = () => {
    const data = new Uint8ClampedArray(SIDE * SIDE * 4);
    for (let y = 0; y < SIDE; y++) {
      for (let x = 0; x < SIDE; x++) {
        const light = (1 - x / 720) * (1 - 0.35 / (1 + Math.exp((210 - x) / 5)));
        const paper = ink(x, y) ? [40, 40, 120] : [250, 240, 215];
        data.set([...paper.map((value) => value * light), 255], (y * SIDE + x) * 4);
      }
    }
    return { data, width: SIDE, height: SIDE };
  };

  it('turns shaded, yellowish paper into even white and keeps the ink colour', () => {
    const clean = cleanPage(page(), 'clean');
    for (const x of [12, 132, 204, 276]) for (const y of [12, 140, 268]) expect(Math.min(...at(clean, x, y))).toBeGreaterThan(245);
    const [red, , blue] = at(clean, 122, 131);
    expect(red).toBeLessThan(70);
    expect(blue).toBeGreaterThan(red + 40);
  });

  it('makes black and white pages without colour', () => {
    const mono = cleanPage(page(), 'mono');
    expect(at(mono, 132, 140)).toEqual([255, 255, 255]);
    expect(at(mono, 122, 131)).toEqual([0, 0, 0]);
  });

  it('does not bleach a large dark picture, and leaves pixels alone when asked', () => {
    const dark = page();
    for (let y = 0; y < 150; y++) for (let x = 0; x < 150; x++) dark.data.set([30, 30, 30], (y * SIDE + x) * 4);
    expect(at(cleanPage(dark, 'clean'), 60, 60)[0]).toBeLessThan(90);
    expect(cleanPage(page(), 'none').data).toEqual(page().data);
  });
});
