import { describe, expect, it } from 'vitest';
import { chooseCrop, exactCrop, mirrorCrop, turnCrop } from './video-crop';

const wide = { width: 1920, height: 1080 };
const tall = { width: 1080, height: 1920 };

describe('chooseCrop', () => {
  it('takes the largest upright area from the middle of a wide video', () => {
    const { box } = chooseCrop('9:16', wide, null);
    expect(box).toEqual({ x: 656.25, y: 0, width: 607.5, height: 1080 });
    expect(exactCrop({ id: '9:16', box }, wide)).toEqual({ x: 656, y: 0, width: 608, height: 1080 });
  });

  it('stays around the place that was chosen before, inside the picture', () => {
    const left = { ...chooseCrop('9:16', wide, null), box: { x: 0, y: 0, width: 607.5, height: 1080 } };
    expect(chooseCrop('1:1', wide, left).box).toEqual({ x: 0, y: 0, width: 1080, height: 1080 });
    expect(chooseCrop('free', wide, left).box).toEqual(left.box);
  });
});

describe('turnCrop', () => {
  const free = { id: 'free', box: { x: 100, y: 50, width: 400, height: 300 } } as const;

  it('follows the content when the video is turned', () => {
    expect(turnCrop(free, wide, 1).box).toEqual({ x: 1080 - 350, y: 100, width: 300, height: 400 });
    expect(turnCrop(turnCrop(free, wide, 1), tall, 3)).toEqual(free);
  });

  it('keeps the chosen ratio', () => {
    const turned = turnCrop(chooseCrop('9:16', wide, null), wide, 1);
    expect(turned.box).toEqual({ x: 0, y: 0, ...tall });
    // 等於整個畫面，不必裁切。
    expect(exactCrop(turned, tall)).toBeNull();
    // 靠左的範圍，往左轉之後在下面。
    const left = { id: '1:1', box: { x: 0, y: 0, width: 1080, height: 1080 } } as const;
    expect(turnCrop(left, wide, 3).box).toEqual({ x: 0, y: 840, width: 1080, height: 1080 });
  });
});

it('mirrors the area together with the video', () => {
  const crop = { id: 'free', box: { x: 100, y: 50, width: 400, height: 300 } } as const;
  expect(mirrorCrop(crop, wide, 'x').box.x).toBe(1420);
  expect(mirrorCrop(crop, wide, 'y').box.y).toBe(730);
});

describe('exactCrop', () => {
  it('gives even sizes that fit, also for videos with odd sizes', () => {
    const odd = { width: 641, height: 361 };
    expect(exactCrop({ id: 'free', box: { x: 340.4, y: 0, width: 300.6, height: 361 } }, odd)).toEqual({ x: 340, y: 0, width: 300, height: 360 });
    expect(exactCrop({ id: 'free', box: { x: 0, y: 0, ...odd } }, odd)).toBeNull();
    expect(exactCrop(null, odd)).toBeNull();
  });
});
