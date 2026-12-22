import { describe, expect, it } from 'vitest';
import { findOverlap, readRowSignature, trimOverlaps, type RowSignature } from './screenshot-overlap';

const WIDTH = 160;
const HEIGHT = 400;

/** 可重現的亂數，讓每一列的圖樣都不同。 */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

/** 模擬文字內容：每 14 列有 8 列是黑白相間的圖樣，其餘空白。 */
function content(seed: number, height: number, noise = 0): Uint8ClampedArray {
  const next = random(seed);
  const grain = random(seed + 1);
  const pixels = new Uint8ClampedArray(WIDTH * height * 4).fill(255);
  let pattern: number[] = [];
  for (let y = 0; y < height; y++) {
    if (y % 14 === 0) pattern = Array.from({ length: WIDTH / 5 }, () => (next() > 0.5 ? 40 : 240));
    for (let x = 0; x < WIDTH; x++) {
      const ink = y % 14 < 8 ? pattern[(Math.floor(x / 5) + (y % 14)) % pattern.length] : 250;
      pixels.fill(ink + (noise ? Math.round((grain() - 0.5) * noise) : 0), (y * WIDTH + x) * 4, (y * WIDTH + x) * 4 + 3);
    }
  }
  return pixels;
}

/** 從長內容截出一個畫面，上下蓋上固定的標題列與輸入列。 */
function screenshot(page: Uint8ClampedArray, scroll: number, header = 40, footer = 50): RowSignature {
  const pixels = page.slice(scroll * WIDTH * 4, (scroll + HEIGHT) * WIDTH * 4);
  pixels.set(content(901, header), 0);
  pixels.set(content(902, footer), (HEIGHT - footer) * WIDTH * 4);
  return readRowSignature(pixels, WIDTH, HEIGHT);
}

describe('findOverlap', () => {
  const page = content(7, 1600);

  it('joins two scrolled screenshots and drops the repeated header and footer', () => {
    const overlap = findOverlap(screenshot(page, 0), screenshot(page, 200))!;
    // 上一張留到第 n 列、下一張從第 n − 200 列開始，內容才會剛好接上。
    expect(HEIGHT - overlap.bottom - overlap.top).toBe(200);
    expect(overlap.top).toBeGreaterThanOrEqual(40);
    expect(overlap.bottom).toBeGreaterThanOrEqual(50);
  });

  it('tolerates compression noise', () => {
    const noisy = content(7, 1600, 14);
    const overlap = findOverlap(screenshot(page, 100), screenshot(noisy, 333))!;
    expect(HEIGHT - overlap.bottom - overlap.top).toBe(233);
  });

  it('does not join unrelated, identical or differently sized images', () => {
    expect(findOverlap(screenshot(page, 0), screenshot(content(55, 1600), 0))).toBeNull();
    expect(findOverlap(screenshot(page, 0), screenshot(page, 900))).toBeNull();
    expect(findOverlap(screenshot(page, 200), screenshot(page, 0))).toBeNull();
    expect(findOverlap(screenshot(page, 0), screenshot(page, 0))).toBeNull();
    const blank = readRowSignature(new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(255), WIDTH, HEIGHT);
    expect(findOverlap(blank, blank)).toBeNull();
    expect(findOverlap(screenshot(page, 0), readRowSignature(content(7, 300).slice(0, 80 * 300 * 4), 80, 300))).toBeNull();
  });
});

describe('trimOverlaps', () => {
  const page = content(7, 1600);

  it('joins neighbours only and counts them', () => {
    const { trims, joined } = trimOverlaps([screenshot(page, 0), screenshot(page, 200), null, screenshot(page, 400)]);
    expect(joined).toBe(1);
    expect(trims[0].bottom + trims[1].top).toBe(200);
    expect(trims.slice(2)).toEqual([{ top: 0, bottom: 0 }, { top: 0, bottom: 0 }]);
  });

  it('skips a join that would leave nothing of the previous image', () => {
    const image = screenshot(page, 0);
    const { trims, joined } = trimOverlaps([image, image, image], () => ({ bottom: 210, top: 200 }));
    expect(joined).toBe(1);
    expect(trims).toEqual([{ top: 0, bottom: 210 }, { top: 200, bottom: 0 }, { top: 0, bottom: 0 }]);
  });
});
