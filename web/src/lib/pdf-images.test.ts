import { describe, expect, it } from 'vitest';
import { imagePdfLayout } from './pdf-images';

describe('image PDF page layout', () => {
  it.each([[2400, 1200], [600, 2400]])('fits and centers %i × %i in portrait A4', (width, height) => {
    const layout = imagePdfLayout(width, height, 'a4');
    expect(layout.pageWidth).toBeCloseTo(595.28);
    expect(layout.pageHeight).toBeCloseTo(841.89);
    expect(layout.width / layout.height).toBeCloseTo(width / height);
    expect(layout.x).toBeGreaterThanOrEqual(24);
    expect(layout.y).toBeGreaterThanOrEqual(24);
    expect(Math.min(layout.x, layout.y)).toBeCloseTo(24);
    expect(layout.x * 2 + layout.width).toBeCloseTo(layout.pageWidth);
    expect(layout.y * 2 + layout.height).toBeCloseTo(layout.pageHeight);
  });

  it('uses 96 dpi without margins for original dimensions', () => {
    expect(imagePdfLayout(640, 480, 'original')).toEqual({
      pageWidth: 480, pageHeight: 360, width: 480, height: 360, x: 0, y: 0,
    });
  });
});
