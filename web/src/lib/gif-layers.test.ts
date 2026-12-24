import { afterEach, expect, it, vi } from 'vitest';
import type { Box } from './crop-box';
import { framesDuring, gifLayers, trimPicture } from './gif-layers';
import { UPRIGHT } from './turn';
import type { VideoRedaction } from './video-redact';

const frames = [0, 10, 20, 30].map((start) => ({ startSec: start / 100, endSec: (start + 10) / 100 }));
const item = (box: Box, change: Partial<VideoRedaction> = {}): VideoRedaction =>
  ({ id: 1, box, fill: { kind: 'color', color: '#102030' }, startSec: 0, endSec: Infinity, ...change });
const source = { width: 400, height: 100 };
const kept = { x: 50, y: 0, width: 200, height: 100 };

afterEach(() => vi.unstubAllGlobals());

it('covers every frame that is partly inside the time', () => {
  const during = (startSec: number, endSec: number) => Object.values(framesDuring(frames, { startSec, endSec }));
  expect(during(0, Infinity)).toEqual([0, 4]);
  expect(during(0.1, 0.3)).toEqual([1, 3]);
  expect(during(0.11, 0.31)).toEqual([1, 4]);
  // 換位置的那一刻，前後兩個方框不會重疊，也不會漏掉。
  expect([during(0, 0.2), during(0.2, 0.4)]).toEqual([[0, 2], [2, 4]]);
  expect(during(0.4, 2)).toEqual([0, 0]);
});

it('keeps only the part of a picture that has something in it', () => {
  const data = new Uint8ClampedArray(5 * 4 * 4);
  data.set([1, 2, 3, 9], (1 * 5 + 3) * 4);
  data.set([4, 5, 6, 255], (2 * 5 + 1) * 4);
  const { area, pixels } = trimPicture({ data, width: 5, height: 4 } as ImageData)!;
  expect(area).toEqual({ x: 1, y: 1, width: 3, height: 2 });
  expect([...pixels]).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 9, 4, 5, 6, 255, 0, 0, 0, 0, 0, 0, 0, 0]);
  expect(trimPicture({ data: new Uint8ClampedArray(16), width: 2, height: 2 } as ImageData)).toBeNull();
});

it('places the boxes on the cropped picture and leaves out what was cropped away', () => {
  const layers = gifLayers({
    redactions: [
      item({ x: 40.5, y: 10, width: 20, height: 2 }),
      item({ x: 0, y: 0, width: 50, height: 50 }),
      item({ x: 100, y: 40, width: 80, height: 40 }, { fill: { kind: 'mosaic', level: 'medium' }, startSec: 0.2, endSec: 0.3 }),
      item({ x: 100, y: 40, width: 80, height: 40 }, { startSec: 5 }),
    ],
    mark: null, source, turn: UPRIGHT, kept, frames,
  });
  expect(layers).toHaveLength(2);
  expect(layers[0]).toMatchObject({ area: { x: 0, y: 10, width: 11, height: 2 }, first: 0, end: 4 });
  expect([...(layers[0]!.cover as { pixels: Uint8Array }).pixels.slice(-4)]).toEqual([0x10, 0x20, 0x30, 255]);
  // 短邊 40 分成 4 格，每格 10 像素。
  expect(layers[1]).toEqual({ area: { x: 50, y: 40, width: 80, height: 40 }, first: 2, end: 3, cover: { columns: 8, rows: 4 } });
});

it('moves the boxes along when the picture is turned', () => {
  const layers = gifLayers({
    redactions: [item({ x: 10, y: 20, width: 30, height: 40 })],
    mark: null, source, turn: { rotation: 90, flipH: false, flipV: false }, kept: { x: 0, y: 0, width: 100, height: 400 }, frames,
  });
  expect(layers.map(({ area }) => area)).toEqual([{ x: 40, y: 10, width: 40, height: 30 }]);
});

it('puts the text on top of the boxes, at its place inside the cropped picture', () => {
  const sizes: number[][] = [];
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(public width: number, public height: number) { sizes.push([width, height]); }
    getContext() {
      const { width, height } = this;
      const data = new Uint8ClampedArray(width * height * 4);
      data.set([255, 255, 255, 255], (30 * width + 20) * 4);
      return new Proxy({}, {
        get: (_, name) => (name === 'measureText' ? () => ({ width: 50 }) : name === 'getImageData' ? () => ({ data, width, height }) : () => undefined),
        set: () => true,
      });
    }
  });
  const mark = { options: { mark: { kind: 'text', text: '早安', color: '#ffffff', scale: 6 }, opacity: 100, position: 'bottom' }, startSec: 0.1, endSec: 0.2 } as const;
  const layers = gifLayers({ source, turn: UPRIGHT, redactions: [item({ x: 60, y: 0, width: 10, height: 10 })], mark, kept, frames });
  expect(sizes).toEqual([[200, 100]]);
  expect(layers[1]).toMatchObject({ area: { x: 20, y: 30, width: 1, height: 1 }, first: 1, end: 2 });
});
