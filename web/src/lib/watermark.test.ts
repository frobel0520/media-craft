import { describe, expect, it } from 'vitest';
import {
  WATERMARK_TILE_ANGLE, logoBox, normalizeWatermarkText, textBox, uniqueNames, validateWatermarkFiles, watermarkAnchors,
  watermarkFontSize, watermarkOutputName, type MarkBox,
} from './watermark';

function file(name: string, size = 10): File {
  return new File([new Uint8Array(size)], name);
}

describe('watermark layout', () => {
  it('scales the font from the shorter side with a readable floor', () => {
    expect(watermarkFontSize(4000, 3000, 5)).toBe(150);
    expect(watermarkFontSize(100, 50, 1)).toBe(8);
    expect(watermarkFontSize(1000, 1000, 99)).toBe(200);
  });

  it('keeps corner text inside the image with a margin', () => {
    const [bottomRight] = watermarkAnchors(1000, 600, textBox(200, 40), 'bottom-right');
    expect(bottomRight.x + 100).toBeLessThan(1000);
    expect(bottomRight.y + 20).toBeLessThan(600);
    const [topLeft] = watermarkAnchors(1000, 600, textBox(200, 40), 'top-left');
    expect(topLeft.x - 100).toBeGreaterThan(0);
    expect(topLeft.y - 20).toBeGreaterThan(0);
    expect(watermarkAnchors(1000, 600, textBox(200, 40), 'center')).toEqual([{ x: 500, y: 300 }]);
  });

  it('fits logos by their longer side and keeps them inside the photo', () => {
    const photo = { width: 1000, height: 600 };
    expect(logoBox(photo, { width: 400, height: 100 }, 50)).toMatchObject({ width: 300, height: 75 });
    expect(logoBox(photo, { width: 100, height: 400 }, 50)).toMatchObject({ width: 75, height: 300 });
    const largest = logoBox(photo, { width: 10, height: 10 }, 100);
    const [corner] = watermarkAnchors(1000, 600, largest, 'bottom-right');
    expect(corner.x + largest.width / 2).toBeLessThan(1000);
    expect(corner.y - largest.height / 2).toBeGreaterThan(0);
  });

  it('tiles the whole photo with a bounded number of copies', () => {
    const anchors = watermarkAnchors(1200, 800, textBox(180, 40), 'tile');
    expect(anchors.some(({ x, y }) => x < 100 && y < 100)).toBe(true);
    expect(anchors.some(({ x, y }) => x > 1100 && y > 700)).toBe(true);
    expect(anchors.some(({ x, y }) => x < 100 && y > 700)).toBe(true);
    expect(anchors.some(({ x, y }) => x > 1100 && y < 100)).toBe(true);
    expect(watermarkAnchors(8192, 8192, textBox(8, 8), 'tile').length).toBeLessThanOrEqual(400);
  });

  it.each<[string, MarkBox]>([
    ['short text', textBox(120, 40)],
    ['long text', textBox(900, 40)],
    ['wide logo', logoBox({ width: 1200, height: 800 }, { width: 800, height: 100 }, 60)],
    ['tall logo', logoBox({ width: 1200, height: 800 }, { width: 100, height: 800 }, 30)],
  ])('never overlaps tiled copies: %s', (_, box) => {
    // Turned back by the tile angle, the copies are plain rectangles.
    const [cos, sin] = [Math.cos(-WATERMARK_TILE_ANGLE), Math.sin(-WATERMARK_TILE_ANGLE)];
    const flat = watermarkAnchors(1200, 800, box, 'tile').map(({ x, y }) => ({ x: x * cos - y * sin, y: x * sin + y * cos }));
    for (const [index, a] of flat.entries()) {
      for (const b of flat.slice(index + 1)) {
        expect(Math.abs(a.x - b.x) > box.width || Math.abs(a.y - b.y) > box.height).toBe(true);
      }
    }
  });
});

describe('watermark inputs and names', () => {
  it('accepts JPEG, PNG and WebP within the batch limits', () => {
    expect(validateWatermarkFiles([file('a.JPG'), file('b.png'), file('c.webp')])).toBeNull();
    expect(validateWatermarkFiles([file('a.gif')])).toMatch(/JPEG/);
    expect(validateWatermarkFiles([file('a.png', 0)])).toMatch(/非空白/);
    expect(validateWatermarkFiles(Array.from({ length: 21 }, (_, i) => file(`${i}.png`)))).toMatch(/20/);
  });

  it('strips control characters and limits text length', () => {
    expect(normalizeWatermarkText('  a\nb\u0007c  ')).toBe('a b c');
    expect(normalizeWatermarkText('x'.repeat(200))).toHaveLength(80);
  });

  it('names outputs by encoded type and de-duplicates them', () => {
    expect(watermarkOutputName('photo.jpeg', 'image/jpeg')).toBe('photo-watermark.jpg');
    expect(watermarkOutputName('scan.webp', 'image/png')).toBe('scan-watermark.png');
    expect(uniqueNames(['a.png', 'a.png', 'b.png', 'a.png'])).toEqual(['a.png', 'a-2.png', 'b.png', 'a-3.png']);
  });
});
