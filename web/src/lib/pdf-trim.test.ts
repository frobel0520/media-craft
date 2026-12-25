import { describe, expect, it } from 'vitest';
import { cuts, findMargins, marginsOf, NO_MARGINS, planTrims, trimmedBox, type Margins } from './pdf-trim';

type Area = [x: number, y: number, width: number, height: number, color: [number, number, number]];
const BLACK: Area[4] = [20, 20, 20];

/** 一張純色的紙，加上幾塊顏色。 */
function sheet(paper: Area[4], areas: Area[], noise = 0) {
  const [width, height] = [200, 300];
  const data = new Uint8ClampedArray(width * height * 4);
  const put = (x: number, y: number, color: Area[4]) => data.set([...color, 255], (y * width + x) * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const shift = noise ? ((x * 7 + y * 13) % (noise * 2 + 1)) - noise : 0;
      put(x, y, paper.map((value) => value + shift) as Area[4]);
    }
  }
  for (const [left, top, across, down, color] of areas) {
    for (let y = top; y < top + down; y++) for (let x = left; x < left + across; x++) put(x, y, color);
  }
  return { data, width, height };
}
const margins = (left: number, top: number, right: number, bottom: number): Margins => ({ left, top, right, bottom });

describe('findMargins', () => {
  it('measures the blank space around the content', () => {
    expect(findMargins(sheet([255, 255, 255], [[40, 30, 100, 200, BLACK], [90, 270, 4, 6, BLACK]]))).toEqual(margins(40, 30, 60, 24));
  });

  it('keeps pale shades on a clean page, and ignores the grain and dust of a scan', () => {
    const pale: Area = [20, 25, 160, 100, [232, 240, 252]];
    expect(findMargins(sheet([255, 255, 255], [pale]))).toEqual(margins(20, 25, 20, 175));
    const dust: Area[] = [[10, 10, 1, 1, BLACK], [180, 280, 2, 2, BLACK]];
    expect(findMargins(sheet([225, 220, 205], [[50, 60, 80, 90, BLACK], ...dust], 9))).toEqual(margins(50, 60, 70, 150));
  });

  it('keeps a page number and the full stop next to a word', () => {
    const stop: Area = [152, 100, 1, 1, BLACK];
    expect(findMargins(sheet([255, 255, 255], [[60, 90, 90, 11, BLACK], stop, [98, 280, 2, 7, BLACK]]))).toEqual(margins(60, 90, 47, 13));
  });

  it('ignores the dark strip a scanner leaves at the edges, but not a coloured or thick one', () => {
    const text: Area = [50, 60, 80, 90, BLACK];
    const white: Area[4] = [250, 250, 250];
    expect(findMargins(sheet(white, [text, [0, 0, 4, 300, BLACK], [0, 0, 200, 3, BLACK]]))).toEqual(margins(50, 60, 70, 150));
    expect(findMargins(sheet(white, [text, [0, 0, 4, 300, [20, 60, 200]]]))).toEqual(margins(0, 0, 70, 0));
    expect(findMargins(sheet(white, [text, [0, 0, 12, 300, BLACK]]))).toEqual(margins(0, 0, 70, 0));
  });

  it('tells a blank page from one without margins', () => {
    expect(findMargins(sheet([255, 255, 255], []))).toBeNull();
    // 深色底的簡報：四周不是白邊。
    expect(findMargins(sheet([30, 40, 80], [[50, 60, 80, 90, [255, 255, 255]]]))).toEqual(NO_MARGINS);
  });
});

describe('planTrims', () => {
  const found = [margins(0, 0, 0, 0), margins(60, 50, 30, 40), margins(30, 45, 60, 80), null, margins(50, 50, 20, 40)];
  const all = [0, 1, 2, 3, 4];
  const auto = (plans: ReturnType<typeof planTrims>) => [...plans.values()].map((plan) => plan.auto);

  it('uses the narrowest margins of the pages that are cut together', () => {
    const together = margins(20, 35, 10, 30);
    // 封面滿版，不能讓其他頁也跟著不裁；空白頁和大家一樣大。
    expect(auto(planTrims(found, all, 'all', 10))).toEqual([NO_MARGINS, together, together, together, together]);
    expect([...planTrims(found, all, 'all', 10).values()].map(({ flush }) => flush)).toEqual([true, false, false, false, false]);
    const [inner, outer] = [margins(50, 40, 20, 30), margins(20, 35, 10, 30)];
    expect(auto(planTrims(found, all, 'sides', 10))).toEqual([NO_MARGINS, inner, outer, inner, outer]);
    expect(auto(planTrims(found, all, 'each', 0))).toEqual([NO_MARGINS, found[1], found[2], NO_MARGINS, found[4]]);
  });

  it('looks only at the chosen pages, and cuts nothing before it has looked', () => {
    const plans = planTrims(found, [1, 4], 'all', 0);
    expect([...plans.keys()]).toEqual([1, 4]);
    expect(plans.get(1)!.auto).toEqual(margins(50, 50, 20, 40));
    const before = planTrims(null, all, 'all', 0);
    expect(auto(before).some(cuts)).toBe(false);
    expect(new Set([...before.values()].map(({ group }) => group))).toEqual(new Set(['all']));
  });
});

describe('trimmedBox', () => {
  const page = { width: 200, height: 300 };
  it('turns margins into the part that is left, and back', () => {
    const box = trimmedBox(page, margins(20, 30, 40, 50));
    expect(box).toEqual({ x: 20, y: 30, width: 140, height: 220 });
    expect(marginsOf(box, page)).toEqual(margins(20, 30, 40, 50));
  });

  it('always leaves something on a page much smaller than the others', () => {
    const box = trimmedBox({ width: 100, height: 20 }, margins(90, 30, 90, 30));
    expect(box.width).toBeCloseTo(36);
    expect(box).toMatchObject({ x: 32, y: 0, height: 20 });
  });
});
