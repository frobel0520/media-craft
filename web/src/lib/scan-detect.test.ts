import { describe, expect, it } from 'vitest';
import type { Point } from './retouch';
import { detectPaper, isConvex, type Pixels } from './scan-detect';

const inside = (corners: readonly Point[], x: number, y: number) => corners.every((a, index) => {
  const b = corners[(index + 1) % corners.length];
  return (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) >= 0;
});

/** 畫一張照片：`shade` 回傳每個點的灰階。 */
function photo(width: number, height: number, shade: (x: number, y: number) => number): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // 固定的雜訊，每次測試都一樣。
      const level = shade(x, y) + (((x * 7919 + y * 104729) % 7) - 3);
      data.set([level, level, level, 255], (y * width + x) * 4);
    }
  }
  return { data, width, height };
}

const PAPER = [{ x: 130, y: 90 }, { x: 640, y: 60 }, { x: 700, y: 520 }, { x: 60, y: 540 }];
const text = (x: number, y: number) => y % 24 < 6 && x % 11 < 7 && x > 200 && x < 560 && y > 130 && y < 480;

describe('detectPaper', () => {
  it('finds a tilted page with text, uneven light and a hard shadow', () => {
    const found = detectPaper(photo(800, 600, (x, y) => {
      const light = 1 - x / 2400 - (x > 380 && y > 260 ? 0.3 : 0);
      return (inside(PAPER, x, y) ? (text(x, y) ? 50 : 235) : 95) * light;
    }));
    expect(found).not.toBeNull();
    found!.forEach(({ x, y }, index) => {
      expect(Math.abs(x * 800 - PAPER[index].x)).toBeLessThan(8);
      expect(Math.abs(y * 600 - PAPER[index].y)).toBeLessThan(8);
    });
    // 只往內縮，不會把桌面帶進來。
    for (const { x, y } of found!) expect(inside(PAPER, x * 800, y * 600)).toBe(true);
  });

  it('finds a dark page on a bright table', () => {
    const found = detectPaper(photo(800, 600, (x, y) => (inside(PAPER, x, y) ? 70 : 220)));
    expect(Math.abs(found![2].x * 800 - PAPER[2].x)).toBeLessThan(8);
  });

  it('finds a coloured card that is as dark as the table in its weakest colour', () => {
    const { data, ...size } = photo(800, 600, () => 150);
    for (let y = 0; y < 600; y++) for (let x = 0; x < 800; x++) if (inside(PAPER, x, y)) data.set([152, 208, 176], (y * 800 + x) * 4);
    const found = detectPaper({ data, ...size });
    found!.forEach(({ x, y }, index) => expect(Math.hypot(x * 800 - PAPER[index].x, y * 600 - PAPER[index].y)).toBeLessThan(8));
  });

  it('gives up when there is no page, or only a printed frame', () => {
    expect(detectPaper(photo(600, 400, () => 128))).toBeNull();
    expect(detectPaper(photo(600, 400, (x, y) => {
      const line = (at: number, from: number) => at >= from && at < from + 5;
      const frame = (line(x, 100) || line(x, 480)) && y >= 80 && y < 325 || (line(y, 80) || line(y, 320)) && x >= 100 && x < 485;
      return frame ? 20 : 235;
    }))).toBeNull();
  });
});

it('tells a usable shape from a folded one', () => {
  expect(isConvex(PAPER)).toBe(true);
  expect(isConvex([PAPER[1], PAPER[0], PAPER[2], PAPER[3]])).toBe(false);
  expect(isConvex([PAPER[0], PAPER[1], { x: 200, y: 200 }, PAPER[3]])).toBe(false);
});
