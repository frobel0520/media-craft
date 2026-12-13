import { describe, expect, it } from 'vitest';
import {
  normalizeWatermarkText, uniqueNames, validateWatermarkFiles, watermarkAnchors, watermarkFontSize, watermarkOutputName,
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
    const [bottomRight] = watermarkAnchors(1000, 600, 200, 40, 'bottom-right');
    expect(bottomRight.x + 100).toBeLessThan(1000);
    expect(bottomRight.y + 20).toBeLessThan(600);
    const [topLeft] = watermarkAnchors(1000, 600, 200, 40, 'top-left');
    expect(topLeft.x - 100).toBeGreaterThan(0);
    expect(topLeft.y - 20).toBeGreaterThan(0);
    expect(watermarkAnchors(1000, 600, 200, 40, 'center')).toEqual([{ x: 500, y: 300 }]);
  });

  it('tiles across the rotated diagonal with a bounded number of copies', () => {
    const anchors = watermarkAnchors(1200, 800, 180, 40, 'tile');
    expect(anchors.length).toBeGreaterThan(4);
    expect(anchors.some(({ x, y }) => x < 0 && y < 0)).toBe(true);
    expect(anchors.some(({ x, y }) => x > 1200 && y > 800)).toBe(true);
    expect(watermarkAnchors(8192, 8192, 8, 8, 'tile').length).toBeLessThanOrEqual(400);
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
