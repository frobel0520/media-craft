import { describe, expect, it, vi } from 'vitest';
import { fadeLevel, fadePainter, fadePlanes } from './video-fade';

describe('fadeLevel', () => {
  const fade = { inSec: 1, outSec: 2 };
  it.each([[0, 0], [0.25, 0.25], [1, 1], [5, 1], [8, 1], [9, 0.5], [10, 0], [11, 0]])('at %s seconds of 10 it is %s', (at, level) => {
    expect(fadeLevel(fade, at, 10)).toBe(level);
  });

  it('is gone at the end of the last frame, and shares a clip that is too short', () => {
    expect(fadeLevel(fade, 9.5, 10, 10)).toBe(0);
    // 1.5 秒：淡入 0.5 秒、淡出 1 秒。
    expect([0.25, 0.5, 1].map((at) => fadeLevel(fade, at, 1.5))).toEqual([0.5, 1, 0.5]);
    expect(fadeLevel({ inSec: 0, outSec: 0 }, 0, 0)).toBe(1);
  });
});

describe('fadePainter', () => {
  it('covers the picture only while fading', () => {
    const fillRect = vi.fn();
    const context = { canvas: { width: 40, height: 30 }, save() {}, restore() {}, fillRect, globalAlpha: 1, fillStyle: '' };
    const { paint, changes } = fadePainter({ inSec: 0.5, outSec: 0, color: '#ffffff' }, 4)!;
    paint(context as unknown as CanvasRenderingContext2D, 2, 2.1);
    paint(context as unknown as CanvasRenderingContext2D, 3.9, 4);
    expect(fillRect).not.toHaveBeenCalled();
    paint(context as unknown as CanvasRenderingContext2D, 0.125, 0.2);
    expect([context.globalAlpha, context.fillStyle, fillRect.mock.calls]).toEqual([0.75, '#ffffff', [[0, 0, 40, 30]]]);
    expect([changes[0], changes.at(-1), changes.length]).toEqual([0, 0.5, 16]);
  });

  it('is not needed without a fade', () => {
    expect(fadePainter(null, 5)).toBeNull();
    expect(fadePainter({ inSec: 0, outSec: 0, color: '#000000' }, 5)).toBeNull();
  });
});

it('changes the volume of every channel, wherever the block starts', () => {
  const planes = [new Float32Array(8).fill(1), new Float32Array(8).fill(0.5)];
  fadePlanes(planes, { inSec: 1, outSec: 0 }, 0.5, 8, 10);
  expect([...planes[0]!]).toEqual([0.5, 0.625, 0.75, 0.875, 1, 1, 1, 1]);
  expect(planes[1]![1]).toBe(0.3125);
  const end = [new Float32Array(4).fill(1)];
  fadePlanes(end, { inSec: 0, outSec: 1 }, 9, 4, 10);
  expect([...end[0]!]).toEqual([1, 0.75, 0.5, 0.25]);
});
