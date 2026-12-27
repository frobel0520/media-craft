import { afterEach, expect, it, vi } from 'vitest';
import { markBox, markPainter, offsetAt, type VideoMark } from './video-mark';

/** 每個字都是 50 px 寬。 */
const measuring = (fillText = vi.fn()) => new Proxy({}, {
  get: (_, name) => (name === 'fillText' ? fillText : name === 'measureText' ? () => ({ width: 50 }) : () => undefined), set: () => true,
}) as CanvasRenderingContext2D;
const mark: VideoMark = {
  options: { mark: { kind: 'text', text: '標題', color: '#ffffff', scale: 10 }, opacity: 100, position: 'tile' }, startSec: 2, endSec: 4,
};
const size = { width: 640, height: 360 };

afterEach(() => vi.unstubAllGlobals());

function stubCanvas() {
  const fillText = vi.fn();
  const sizes: number[][] = [];
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(width: number, height: number) { sizes.push([width, height]); }
    getContext = () => measuring(fillText);
  });
  return { fillText, sizes };
}

it('draws the text once and repeats it only while it should be visible', () => {
  const { fillText, sizes } = stubCanvas();
  const paint = markPainter(mark, 640, 360);
  expect(sizes.at(-1)).toEqual([640, 360]);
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

it('only keeps the part with the text, with room for its shadow', () => {
  const { sizes } = stubCanvas();
  const drawImage = vi.fn();
  // 字高 36 px，離邊緣 29 px；四周多留 22 px。
  markPainter({ ...mark, options: { ...mark.options, position: 'top-left' } }, 640, 360)({ drawImage } as unknown as CanvasRenderingContext2D, 3);
  expect(sizes.at(-1)).toEqual([94, 80]);
  expect(drawImage.mock.calls[0]!.slice(1)).toEqual([7, 7]);
  // 拖到畫面外面，看不到就不用畫。
  drawImage.mockClear();
  markPainter({ ...mark, options: { ...mark.options, position: 'top-left', offset: { x: 2, y: 0 } } }, 640, 360)({ drawImage } as unknown as CanvasRenderingContext2D, 3);
  expect(drawImage).not.toHaveBeenCalled();
});

it('goes where it was dragged, on any picture size', () => {
  const context = measuring();
  const options = { ...mark.options, position: 'bottom' } as const;
  const start = markBox(context, size, options);
  expect(start).toEqual({ x: 295, y: 360 - 29 - 36, width: 50, height: 36 });
  const offset = offsetAt(context, size, options, { ...start, x: start.x + 64, y: start.y - 90 });
  expect(offset).toEqual({ x: 0.1, y: -0.25 });
  expect(markBox(context, size, { ...options, offset })).toEqual({ ...start, x: 359, y: 205 });
  // 再拖一次，仍然從九宮格的位置算起。
  expect(offsetAt(context, size, { ...options, offset }, start)).toEqual({ x: 0, y: 0 });
  expect(markBox(context, size, { ...options, position: 'tile', offset })).toEqual({ x: 0, y: 0, ...size });
  // 比畫面還寬的字只能上下移動。
  const narrow = { width: 40, height: 360 };
  expect(offsetAt(context, narrow, options, { x: -10, y: 0, width: 50, height: 8 })).toMatchObject({ x: 0 });
});
