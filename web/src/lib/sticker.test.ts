import { describe, expect, it } from 'vitest';
import { chooseMethod, countProblem, plainColor, removePlain, STICKER_COUNTS, stickerName } from './sticker';

const WHITE = [255, 255, 255, 255];
function pixels(width: number, height: number, at: (x: number, y: number) => number[]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(at(x, y), (y * width + x) * 4);
  return { data, width, height };
}
const read = ({ data, width }: { data: Uint8ClampedArray; width: number }, x: number, y: number) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];

it('names the images the way the upload expects', () => {
  expect([0, 8, 39].map((index) => stickerName(index))).toEqual(['01.png', '09.png', '40.png']);
  expect(stickerName(4, 3)).toBe('005.png');
});

describe('countProblem', () => {
  it('says how many images are missing for a fixed set', () => {
    const line = { name: 'LINE', counts: STICKER_COUNTS };
    for (const count of STICKER_COUNTS) expect(countProblem(count, line)).toBe('');
    expect(countProblem(5, line)).toBe('LINE 一組要 8、16、24、32 或 40 張，請再加 3 張');
    expect(countProblem(10, line)).toBe('LINE 一組要 8、16、24、32 或 40 張，請再加 6 張或移除 2 張');
    expect(countProblem(43, line)).toBe('LINE 一組要 8、16、24、32 或 40 張，請移除 3 張');
  });
  it('accepts any number within a range', () => {
    const range = { name: 'WhatsApp', min: 3, max: 30 };
    expect([3, 17, 30].map((count) => countProblem(count, range))).toEqual(['', '', '']);
    expect(countProblem(1, range)).toBe('WhatsApp 一組至少 3 張，請再加 2 張');
    expect(countProblem(34, range)).toBe('WhatsApp 一組最多 30 張，請移除 4 張');
  });
});

describe('chooseMethod', () => {
  it('keeps artwork that is already transparent', () => {
    expect(chooseMethod(pixels(40, 40, (x) => (x < 10 ? [0, 0, 0, 0] : [200, 30, 30, 255])))).toBe('keep');
  });
  it('recognises a drawing on plain paper, even when it touches the edge', () => {
    const drawing = pixels(60, 60, (x, y) => (x > 25 && x < 33 ? [20, 20, 20, 255] : [250 - (y % 3), 250, 248, 255]));
    expect(chooseMethod(drawing)).toBe('plain');
    expect(plainColor(drawing)!.every((value) => value > 245)).toBe(true);
  });
  it('treats everything else as a photo', () => {
    expect(chooseMethod(pixels(60, 60, (x, y) => [x * 4, y * 4, 120, 255]))).toBe('photo');
  });
});

describe('removePlain', () => {
  it('clears the paper but keeps white parts inside the drawing', () => {
    // 白紙上的黑色圓環，圓環裡面也是白色。
    const ring = pixels(60, 60, (x, y) => {
      const radius = Math.hypot(x - 30, y - 30);
      return radius > 12 && radius < 20 ? [0, 0, 0, 255] : WHITE;
    });
    removePlain(ring);
    expect(read(ring, 2, 2)[3]).toBe(0);
    expect(read(ring, 30, 14)).toEqual([0, 0, 0, 255]);
    expect(read(ring, 30, 30)).toEqual(WHITE);
  });

  it('makes soft edges see-through instead of leaving a white line', () => {
    // 左邊白紙、右邊藍色，中間一格是一半一半的淺藍。
    const edge = pixels(20, 10, (x) => (x < 14 ? WHITE : x === 14 ? [215, 225, 255, 255] : [30, 80, 255, 255]));
    removePlain(edge, [255, 255, 255]);
    const [red, , blue, alpha] = read(edge, 14, 5);
    expect(alpha).toBeGreaterThan(40);
    expect(alpha).toBeLessThan(200);
    expect(red).toBeLessThan(180);
    expect(blue).toBe(255);
    expect(read(edge, 15, 5)).toEqual([30, 80, 255, 255]);
  });

  it('does not eat into pale artwork', () => {
    const pale = pixels(30, 30, (x, y) => (x > 8 && x < 22 && y > 8 && y < 22 ? [255, 214, 214, 255] : WHITE));
    removePlain(pale);
    expect(read(pale, 15, 15)).toEqual([255, 214, 214, 255]);
  });
});
