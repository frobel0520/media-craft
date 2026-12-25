import { describe, expect, it } from 'vitest';
import { frameLayout, hasClearParts, type FrameOptions } from './frame';
import { PHOTO_MAX_PIXELS, PHOTO_MAX_SIDE } from './photo-limits';

const plain: FrameOptions = {
  circle: false, focus: 50, radius: 0, border: 0, borderColor: '#ffffff', padding: 0, ratio: 0, background: [], blur: false, shadow: 'none', maxSide: 0,
};
const layout = (width: number, height: number, patch: Partial<FrameOptions> = {}) => frameLayout(width, height, { ...plain, ...patch });

describe('frameLayout', () => {
  it('keeps the picture at its own size and adds the border and the space around it', () => {
    expect(layout(1600, 1000, { border: 5, padding: 10 })).toMatchObject({
      width: 1900, height: 1300, border: 50, picture: { x: 150, y: 150, width: 1600, height: 1000 },
    });
  });

  it('measures the corner from the shorter side', () => {
    expect(layout(1600, 1000, { radius: 8 })).toMatchObject({ width: 1600, height: 1000, radius: 80 });
    expect(layout(1600, 1000, { radius: 50 }).radius).toBe(500);
  });

  it('cuts a circle from the chosen part of the longer side', () => {
    expect(layout(600, 1000, { circle: true, focus: 0 })).toMatchObject({ width: 600, height: 600, radius: 300, crop: { x: 0, y: 0, width: 600, height: 600 } });
    expect(layout(600, 1000, { circle: true, focus: 100 }).crop).toMatchObject({ x: 0, y: 400 });
    expect(layout(1000, 600, { circle: true }).crop).toMatchObject({ x: 200, y: 0 });
  });

  it('leaves enough room for the shadow', () => {
    const { shadow, picture, height } = layout(1000, 1000, { shadow: 'strong' });
    expect(picture.y).toBeGreaterThan(shadow.blur);
    expect(height - picture.y - picture.height).toBeGreaterThan(shadow.blur + shadow.offset);
    expect(layout(1000, 1000, { shadow: 'strong', padding: 30 }).picture.x).toBe(300);
  });

  it('shrinks everything together when a size is chosen or the result would be too large', () => {
    const small = layout(4000, 3000, { border: 10, maxSide: 1080 });
    expect([small.width, small.height]).toEqual([1080, 845]);
    expect(small.border).toBe(70);
    expect(layout(300, 200, { maxSide: 1080 })).toMatchObject({ width: 300, height: 200 });
    const large = layout(6000, 4000, { padding: 40 });
    expect(large.width * large.height).toBeLessThanOrEqual(PHOTO_MAX_PIXELS * 1.005);
    expect(large.width).toBeLessThanOrEqual(PHOTO_MAX_SIDE);
  });

  it('adds to the shorter side until the shape is right, without cutting the picture', () => {
    expect(layout(1600, 1000, { ratio: 1 })).toMatchObject({ width: 1600, height: 1600, picture: { x: 0, y: 300, width: 1600, height: 1000 } });
    expect(layout(1600, 1000, { ratio: 16 / 9 })).toMatchObject({ width: 1778, height: 1000, picture: { x: 89, y: 0, width: 1600, height: 1000 } });
    expect(layout(1000, 1000, { ratio: 1 })).toMatchObject({ width: 1000, height: 1000, picture: { x: 0, y: 0 } });
    expect(layout(1600, 1000, { ratio: 1, padding: 10 })).toMatchObject({ width: 1800, height: 1800, picture: { x: 100, y: 400 } });
    expect(layout(4000, 3000, { ratio: 4 / 5, maxSide: 1080 })).toMatchObject({ width: 864, height: 1080, picture: { x: 0, y: 216, width: 864, height: 648 } });
    const large = layout(6000, 4000, { ratio: 9 / 16 });
    expect(large.width * large.height).toBeLessThanOrEqual(PHOTO_MAX_PIXELS * 1.005);
    expect(large.width / large.height).toBeCloseTo(9 / 16, 3);
  });

  it('shows a border even on a tiny picture', () => {
    expect(layout(16, 16, { border: 0.5 })).toMatchObject({ border: 1, width: 18, picture: { x: 1 } });
  });
});

it('knows when the result needs transparency', () => {
  expect(hasClearParts(plain)).toBe(false);
  expect(hasClearParts({ ...plain, border: 5 })).toBe(false);
  expect(hasClearParts({ ...plain, radius: 1 })).toBe(true);
  expect(hasClearParts({ ...plain, circle: true })).toBe(true);
  expect(hasClearParts({ ...plain, shadow: 'soft' })).toBe(true);
  expect(hasClearParts({ ...plain, ratio: 1 })).toBe(true);
  expect(hasClearParts({ ...plain, ratio: 1, blur: true })).toBe(false);
  expect(hasClearParts({ ...plain, radius: 8, background: ['#ffffff'] })).toBe(false);
});
