import { describe, expect, it } from 'vitest';
import { clonePixels, pushPixels } from './retouch';
import { fillMaskedPixels } from './retouch-fill';

function fixture(width: number, height: number, color: (index: number) => number[]) {
  return {
    width, height,
    data: new Uint8ClampedArray(Array.from({ length: width * height }, (_, i) => color(i)).flat()),
  };
}

describe('image retouch', () => {
  it('pushes pixels toward the dragged direction and leaves the rest intact', () => {
    const image = fixture(9, 3, (i) => [i % 9 * 20, 0, 0, 255]);
    pushPixels(image, { x: 4, y: 1 }, { x: 1, y: 0 }, 2, 1);
    expect(image.data[(4 + 9) * 4]).toBe(60);
    expect(image.data[9 * 4]).toBe(0);
    expect(image.data[(8 + 9) * 4]).toBe(160);
  });

  it('clones from the offset source and does not change pixels outside the brush', () => {
    const source = fixture(7, 3, (i) => [i % 7 * 20, 0, 0, 255]);
    const patch = { ...source, data: source.data.slice() };
    clonePixels(patch, { x: 0, y: 0 }, source, { x: 4, y: 1 }, { x: -3, y: 0 }, 2);
    expect(patch.data[(4 + 7) * 4]).toBe(20);
    expect(patch.data[(6 + 7) * 4]).toBe(120);
    expect(source.data[(4 + 7) * 4]).toBe(80);
  });

  it('fills a multi-pixel object from the surrounding color, preserving unselected pixels', () => {
    const mask = Uint8Array.from({ length: 36 }, (_, i) => Number(i % 6 >= 2 && i % 6 <= 3 && i >= 12 && i < 24));
    const background = [31, 115, 200, 255];
    const image = fixture(6, 6, (i) => mask[i] ? [255, 24, 25, 255] : background);
    const before = image.data.slice();
    const after = fillMaskedPixels({ ...image, pixels: image.data, mask });
    for (let i = 0; i < mask.length; i++) {
      expect([...after.slice(i * 4, i * 4 + 4)]).toEqual(mask[i] ? background : [...before.slice(i * 4, i * 4 + 4)]);
    }
  });

  it('rejects empty and whole-image masks', () => {
    const pixels = new Uint8ClampedArray(16);
    expect(() => fillMaskedPixels({ pixels, mask: new Uint8Array(4), width: 2, height: 2 })).toThrow('請先塗選');
    expect(() => fillMaskedPixels({ pixels, mask: new Uint8Array(4).fill(255), width: 2, height: 2 })).toThrow('請保留周圍背景');
  });
});
