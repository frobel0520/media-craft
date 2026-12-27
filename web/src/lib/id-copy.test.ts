import { describe, expect, it } from 'vitest';
import { brightenCard, lightPlane } from './card-light';
import { copyText, fitsSideBySide, placeCards, printedSize } from './id-copy';
import { A4 } from './label-sheet';

const card = { width: 85.6, height: 53.98 };

describe('identity copies', () => {
  it('prints cards and passports at their real size, whichever way they are turned', () => {
    const look = { kind: 'card', scale: 1, sideBySide: false } as const;
    expect(printedSize({ width: 1600, height: 1009 }, look)).toEqual(card);
    expect(printedSize({ width: 1009, height: 1600 }, look)).toEqual({ width: 53.98, height: 85.6 });
    expect(printedSize({ width: 1600, height: 1126 }, { ...look, kind: 'passport' })).toEqual({ width: 125, height: 88 });
    expect(printedSize({ width: 1600, height: 1009 }, { ...look, scale: 1.5 }).width).toBeCloseTo(128.4);
  });

  it('fits anything else into half a page, or half the width', () => {
    const look = { kind: 'other', scale: 1, sideBySide: false } as const;
    expect(printedSize({ width: 2000, height: 1000 }, look)).toEqual({ width: 170, height: 85 });
    expect(printedSize({ width: 1000, height: 1000 }, look)).toEqual({ width: 120, height: 120 });
    expect(printedSize({ width: 2000, height: 1000 }, { ...look, sideBySide: true })).toEqual({ width: 87, height: 43.5 });
    expect([fitsSideBySide({ kind: 'card', scale: 1 }), fitsSideBySide({ kind: 'card', scale: 1.5 }), fitsSideBySide({ kind: 'passport', scale: 1 }), fitsSideBySide(look)]).toEqual([true, false, false, true]);
  });

  it('puts the front above the back in the middle of the page', () => {
    const [front, back] = placeCards([card, card], false);
    expect([front!.page, back!.page]).toEqual([0, 0]);
    expect(front!.x).toBeCloseTo((A4.width - 85.6) / 2);
    expect(back!.y - front!.y).toBeCloseTo(53.98 + 12);
    expect(front!.y).toBeCloseTo(A4.height - back!.y - 53.98);
  });

  it('goes two by two when asked, and on to another page when full', () => {
    const pairs = placeCards([card, card, card], true);
    expect(pairs[0]!.y).toBe(pairs[1]!.y);
    expect(pairs[1]!.x - pairs[0]!.x).toBeCloseTo(85.6 + 12);
    // 落單的那一張放中間。
    expect(pairs[2]!.x).toBeCloseTo((A4.width - 85.6) / 2);
    expect(placeCards(Array(8).fill(card), true).map(({ page }) => page)).toEqual(Array(8).fill(0));
    expect(placeCards(Array(6).fill(card), false).map(({ page }) => page)).toEqual([0, 0, 0, 0, 1, 1]);
    for (const { x, y, width, height } of placeCards(Array(8).fill({ width: 128.4, height: 81 }), false)) {
      expect(Math.min(x, y, A4.width - x - width, A4.height - y - height)).toBeGreaterThanOrEqual(12);
    }
  });

  it('writes the purpose with the date, or nothing at all', () => {
    const day = new Date(2027, 0, 5);
    expect(copyText(' 僅供開戶使用 ', day)).toBe('僅供開戶使用 2027/01/05');
    expect(copyText('僅供開戶使用', null)).toBe('僅供開戶使用');
    expect(copyText('  ', day)).toBe('');
  });
});

describe('brightening a card', () => {
  /** 左邊暗、右邊亮的卡片，中間有一塊照片。 */
  const make = () => {
    const [width, height] = [240, 160];
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const shade = 0.6 + (0.3 * x) / width;
        const photo = x > 160 && x < 220 && y > 40 && y < 120;
        data.set([...(photo ? [90, 120, 150] : [230, 220, 225]).map((level) => level * shade), 255], (y * width + x) * 4);
      }
    }
    return { data, width, height };
  };
  const at = ({ data, width }: ReturnType<typeof make>, x: number, y: number) => [...data.slice((y * width + x) * 4, (y * width + x) * 4 + 3)];

  it('evens out the light and keeps the colours of the photo', () => {
    const page = make();
    brightenCard(page, false);
    const [left, right] = [at(page, 10, 80), at(page, 150, 80)];
    expect(Math.min(...left, ...right)).toBeGreaterThan(225);
    expect(Math.abs(left[0]! - right[0]!)).toBeLessThan(8);
    const [red, green, blue] = at(page, 190, 80);
    // 照片沒有被當成影子洗白，三個顏色的比例也一樣。
    expect(blue).toBeLessThan(190);
    expect(green! / red!).toBeCloseTo(120 / 90, 1);
    expect(blue! / red!).toBeCloseTo(150 / 90, 1);
  });

  it('can drop the colours, and leaves dark cards dark', () => {
    const page = make();
    brightenCard(page, true);
    const [red, green, blue] = at(page, 190, 80);
    expect([green, blue]).toEqual([red, red]);
    const dark = { data: new Uint8ClampedArray(48 * 32 * 4).fill(40), width: 48, height: 32 };
    brightenCard(dark, false);
    expect(at(dark, 20, 20)).toEqual([76, 76, 76]);
  });

  it('does not guess where the light comes from when the card is too busy', () => {
    const cells = Array.from({ length: 96 }, (_, index) => ({ x: (index % 12) / 12, y: Math.floor(index / 12) / 8, level: index % 3 ? 40 + ((index * 53) % 200) : 120 }));
    const plane = lightPlane(cells);
    expect(plane(0, 0)).toBe(plane(1, 1));
  });
});
