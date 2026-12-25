import { describe, expect, it } from 'vitest';
import { LONG_MAX_PIXELS, LONG_MAX_SIDE, longImageName, planLong, type LongPage } from './pdf-long-image';

const A4 = { width: 595, height: 842 };
const pages = (count: number, margins?: LongPage['margins']): LongPage[] => Array.from({ length: count }, (_, page) => ({ page, size: A4, margins }));
const START = { width: 1080, gap: 'line' as const, perImage: 0 };
const even = (side: number) => ({ left: side, top: side, right: side, bottom: side });

describe('planLong', () => {
  it('stacks whole pages with a gap', () => {
    const [image, ...others] = planLong(pages(3), START);
    expect(others).toEqual([]);
    // 842 / 595 × 1080
    expect(image!.parts.map(({ y, height }) => [y, height])).toEqual([[0, 1528], [1552, 1528], [3104, 1528]]);
    expect([image!.width, image!.height, image!.reduced, image!.gap]).toEqual([1080, 4632, false, 24]);
    expect(image!.parts[0]!.box).toEqual({ x: 0, y: 0, ...A4 });
    expect(planLong(pages(2), { ...START, gap: 'none' })[0]!.height).toBe(3056);
  });

  it('splits into images of about the same length and never goes over the limits', () => {
    const images = planLong(pages(20), START);
    expect(images.map(({ parts }) => parts.length)).toEqual([7, 7, 6]);
    expect(images.flatMap(({ parts }) => parts.map(({ page }) => page))).toEqual(Array.from({ length: 20 }, (_, page) => page));
    for (const width of [720, 1080, 1600]) {
      for (const { width: wide, height } of planLong(pages(60), { ...START, width })) {
        expect(height).toBeLessThanOrEqual(LONG_MAX_SIDE);
        expect(wide * height).toBeLessThanOrEqual(LONG_MAX_PIXELS);
      }
    }
  });

  it('keeps to the chosen number of pages', () => {
    expect(planLong(pages(7), { ...START, perImage: 3 }).map(({ parts }) => parts.length)).toEqual([3, 3, 1]);
    // 十頁放不進一張時還是會分開。
    expect(planLong(pages(20), { ...START, width: 1600, perImage: 10 }).every(({ height }) => height * 1600 <= LONG_MAX_PIXELS)).toBe(true);
  });

  it('trims both sides alike so the text stays the same size, and top and bottom by page', () => {
    const [image] = planLong([
      { page: 0, size: A4, margins: { left: 80, top: 70, right: 90, bottom: 60 } },
      { page: 4, size: A4, margins: { left: 60, top: 70, right: 100, bottom: 600 } },
    ], START);
    const [first, second] = image!.parts;
    expect(first!.box).toEqual({ x: 44, y: 54, width: 595 - 44 - 74, height: 842 - 54 - 44 });
    expect(second!.box).toMatchObject({ x: 44, width: first!.box.width, height: 842 - 54 - 584 });
    expect(second!.page).toBe(4);
  });

  it('leaves out blank pages when trimming, unless all of them are blank', () => {
    expect(planLong([...pages(1, even(50)), { page: 1, size: A4, margins: null }, { page: 2, size: A4, margins: even(50) }], START)[0]!.parts.map(({ page }) => page)).toEqual([0, 2]);
    expect(planLong(pages(2, null), START)[0]!.parts).toHaveLength(2);
  });

  it('shrinks a single page that is too tall', () => {
    const [image] = planLong([{ page: 0, size: { width: 100, height: 5000 } }], START);
    expect(image).toMatchObject({ reduced: true, height: 14_814, width: 296 });
    expect(image!.parts).toMatchObject([{ y: 0, height: 14_814 }]);
  });
});

it('numbers the images only when there are several', () => {
  expect(longImageName('講義.pdf', 0, 1, 'image/jpeg')).toBe('講義-long.jpg');
  expect(longImageName('a.PDF', 1, 12, 'image/png')).toBe('a-long-02.png');
  expect(longImageName('.pdf', 0, 1, 'image/png')).toBe('page-long.png');
});
