import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Box } from './crop-box';
import { overlayPainter } from './video-overlay';
import { fromTurned, hiddenDuring, redactSpots, shownAt, toTurned, type VideoRedaction } from './video-redact';

const source = { width: 1920, height: 1080 };
const straight = { rotation: 0, flipH: false, flipV: false, crop: null } as const;
const item = (box: Box, change: Partial<VideoRedaction> = {}): VideoRedaction =>
  ({ id: 1, box, fill: { kind: 'color', color: '#000000' }, startSec: 0, endSec: Infinity, ...change });
const plate = { x: 100, y: 50, width: 300, height: 200 };

afterEach(() => vi.unstubAllGlobals());

describe('the covered place', () => {
  it('stays on the same thing when the picture is turned or mirrored', () => {
    expect(toTurned(plate, source, { ...straight, rotation: 90 })).toEqual({ x: 830, y: 100, width: 200, height: 300 });
    expect(toTurned(plate, source, { ...straight, rotation: 180 })).toEqual({ x: 1520, y: 830, width: 300, height: 200 });
    expect(toTurned(plate, source, { ...straight, flipH: true })).toEqual({ x: 1520, y: 50, width: 300, height: 200 });
    // 先翻轉再旋轉，順序和畫影片時一樣。
    expect(toTurned(plate, source, { rotation: 90, flipH: true, flipV: false })).toEqual({ x: 830, y: 1520, width: 200, height: 300 });
  });

  it('comes back unchanged from every direction', () => {
    for (const rotation of [0, 90, 180, 270] as const) {
      for (const flipH of [false, true]) {
        for (const flipV of [false, true]) {
          const direction = { rotation, flipH, flipV };
          expect(fromTurned(toTurned(plate, source, direction), source, direction)).toEqual(plate);
        }
      }
    }
  });

  it('grows outwards to whole pixels when the output is smaller', () => {
    const [spot] = redactSpots([item({ x: 101, y: 51, width: 301, height: 200 })], source, straight, { width: 640, height: 360 });
    expect(spot!.areaDuring(0, 0)).toEqual({ x: 33, y: 17, width: 101, height: 67 });
  });

  it('follows the cropped picture and leaves out what was cropped away', () => {
    const crop = { x: 200, y: 0, width: 1000, height: 1080 };
    const spots = redactSpots([item(plate), item({ x: 1300, y: 0, width: 100, height: 100 })], source, { ...straight, crop }, { width: 500, height: 540 });
    expect(spots.map(({ areaDuring }) => areaDuring(0, 0))).toEqual([{ x: 0, y: 25, width: 100, height: 100 }]);
  });
});

describe('the covered time', () => {
  const part = item(plate, { startSec: 2, endSec: 4 });

  it('covers a little more than asked in the output, never less', () => {
    const frames = [1.8, 1.88, 1.95, 2, 3.95, 4.05, 4.11].map((from) => hiddenDuring(part, from, from + 1 / 30));
    expect(frames).toEqual([false, true, true, true, true, true, false]);
    // 停留很久的一格，只要有一部分在時間內就要遮。
    expect(hiddenDuring(part, 0, 3)).toBe(true);
  });

  it('shows one box at a time in the preview when the place changes', () => {
    const next = item(plate, { startSec: 4 });
    for (const at of [3.996, 4, 4.004]) expect([shownAt(part, at), shownAt(next, at)]).toEqual([false, true]);
    expect([shownAt(part, 3.9), shownAt(next, 3.9)]).toEqual([true, false]);
    // GIF 知道每一格到什麼時候，只要有一部分在時間內就要顯示。
    expect([shownAt(part, 1.5, 2), shownAt(part, 1.5, 2.1), shownAt(part, 3.9, 4.5), shownAt(part, 4, 4.5)]).toEqual([false, true, true, false]);
  });
});

it('covers the picture first and draws the text on top', () => {
  const order: string[] = [];
  const recorder = () => new Proxy({}, {
    get: (_, name) => (name === 'measureText' ? () => ({ width: 50 }) : name === 'drawImage' ? () => order.push('text') : name === 'fillRect' ? () => order.push('box') : () => undefined),
    set: () => true,
  });
  vi.stubGlobal('OffscreenCanvas', class { getContext = recorder; });
  const mark = { options: { mark: { kind: 'text', text: '標題', color: '#ffffff', scale: 6 }, opacity: 100, position: 'center' }, startSec: 0, endSec: Infinity } as const;
  const painter = overlayPainter({ ...straight, color: null, redactions: [item(plate, { startSec: 2, endSec: 4 })], marks: [mark], subtitles: null }, source, source)!;
  const context = recorder() as unknown as CanvasRenderingContext2D;
  order.length = 0;
  painter.paint(context, 3);
  expect(order).toEqual(['box', 'text']);
  order.length = 0;
  painter.paint(context, 6);
  expect(order).toEqual(['text']);
  // 這一格從第 3 秒停到第 7 秒，後半段分開輸出時也要遮。
  order.length = 0;
  painter.paint(context, 6, { fromSec: 3, toSec: 7 });
  expect(order).toEqual(['box', 'text']);
});

it('averages a mosaic by halving, down to a few cells', () => {
  const sizes: number[][] = [];
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(public width: number, public height: number) { sizes.push([width, height]); }
    getContext() { return { drawImage: () => undefined, clearRect: () => undefined }; }
  });
  const [spot] = redactSpots([item({ x: 0, y: 0, width: 400, height: 200 }, { fill: { kind: 'mosaic', level: 'medium' } })], source, straight, source);
  const context = { canvas: {}, drawImage: vi.fn(), clearRect: vi.fn(), save: vi.fn(), restore: vi.fn() } as unknown as CanvasRenderingContext2D;
  spot!.draw(context, spot!.areaDuring(0, 0)!);
  // 同樣大小的下一格不必重新準備。
  spot!.draw(context, spot!.areaDuring(1, 1)!);
  // 每格 50 像素：8 × 4 格，從 32 倍大開始一路減半。
  expect(sizes).toEqual([256, 128, 64, 32, 16, 8].map((width) => [width, width / 2]));
});
