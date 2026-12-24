import { afterEach, expect, it, vi } from 'vitest';
import { markPainter, type VideoMark } from './video-mark';

const mark: VideoMark = {
  options: { mark: { kind: 'text', text: '標題', color: '#ffffff', scale: 6 }, opacity: 100, position: 'tile' }, startSec: 2, endSec: 4,
};

afterEach(() => vi.unstubAllGlobals());

it('draws the text once and repeats it only while it should be visible', () => {
  const fillText = vi.fn();
  const sizes: number[][] = [];
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(width: number, height: number) { sizes.push([width, height]); }
    getContext() {
      return new Proxy({}, { get: (_, name) => (name === 'fillText' ? fillText : name === 'measureText' ? () => ({ width: 50 }) : () => undefined), set: () => true });
    }
  });
  expect(markPainter(null, 640, 360)).toBeNull();
  const paint = markPainter(mark, 640, 360)!;
  expect(sizes).toEqual([[640, 360]]);
  const drawnOnce = fillText.mock.calls.length;
  expect(drawnOnce).toBeGreaterThan(1);

  const drawImage = vi.fn();
  const at = (timeSec: number) => {
    drawImage.mockClear();
    paint({ drawImage } as unknown as CanvasRenderingContext2D, timeSec);
    return drawImage.mock.calls.length;
  };
  expect([0, 1.99, 2, 3.99, 4, 9].map(at)).toEqual([0, 0, 1, 1, 0, 0]);
  expect(fillText).toHaveBeenCalledTimes(drawnOnce);
});
