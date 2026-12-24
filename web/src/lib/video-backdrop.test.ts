import { afterEach, describe, expect, it, vi } from 'vitest';
import { backdropPainter, paddedArea } from './video-backdrop';
import { computeOutputDimensions } from './video-compress';

const wide = { width: 1920, height: 1080 };

describe('paddedArea', () => {
  it('fits the whole picture in the middle, with even sizes', () => {
    expect(paddedArea('9:16', wide)).toEqual({ x: 0, y: -1167, width: 1920, height: 3414 });
    expect(paddedArea('1:1', { width: 405, height: 720 })).toEqual({ x: -157.5, y: 0, width: 720, height: 720 });
  });

  it('has nothing to fill when the shape is already right, or has no fixed shape', () => {
    expect(paddedArea('16:9', wide)).toBeNull();
    expect(paddedArea('free', wide)).toBeNull();
    expect(paddedArea('1:1', { width: 0, height: 0 })).toBeNull();
  });

  it('makes a file that is no larger than the video on its long side', () => {
    expect(computeOutputDimensions(1920, 1080, 0, 0, paddedArea('9:16', wide))).toEqual({ width: 1080, height: 1920 });
    expect(computeOutputDimensions(1920, 1080, 720, 0, paddedArea('9:16', wide))).toEqual({ width: 720, height: 1280 });
    // 轉成直的之後補成正方形。
    expect(computeOutputDimensions(1920, 1080, 0, 90, paddedArea('1:1', { width: 1080, height: 1920 }))).toEqual({ width: 1920, height: 1920 });
  });
});

describe('backdropPainter', () => {
  afterEach(() => vi.unstubAllGlobals());
  const recorder = () => {
    const calls: [string, ...number[]][] = [];
    const context = new Proxy({} as Record<string, unknown>, {
      get: (target, name: string) => target[name] ?? ((...values: unknown[]) => void calls.push([name, ...values.filter((value) => typeof value === 'number')])),
      set: (target, name: string, value) => { target[name] = value; return true; },
    });
    return { calls, context: context as unknown as CanvasRenderingContext2D };
  };

  it('fills only what is outside the picture, over edges that are not whole pixels', () => {
    const { calls, context } = recorder();
    backdropPainter({ kind: 'color', color: '#123456' }, { x: 0, y: 656.25, width: 1080, height: 607.5 }, { width: 1080, height: 1920 })(context);
    expect(context.fillStyle).toBe('#123456');
    expect(calls).toEqual([['fillRect', 0, 0, 1080, 657], ['fillRect', 0, 1263, 1080, 657]]);
  });

  it('takes the blurred picture from the middle, in the shape of the output', () => {
    const steps: { size: number[]; calls: [string, ...number[]][] }[] = [];
    vi.stubGlobal('OffscreenCanvas', class {
      width: number;
      height: number;
      constructor(width: number, height: number) { [this.width, this.height] = [width, height]; }
      getContext() {
        const { calls, context } = recorder();
        steps.push({ size: [this.width, this.height], calls });
        return Object.assign(context, { canvas: this });
      }
    });
    const { calls, context } = recorder();
    backdropPainter({ kind: 'blur' }, { x: 0, y: 420, width: 1080, height: 1080 }, { width: 1080, height: 1920 })(Object.assign(context, { canvas: {} }));
    // 1080 × 1080 的中間 607.5 × 1080，先縮到長邊 34 再放大。
    expect(steps[0]!.calls).toEqual([['drawImage', 236.25, 420, 607.5, 1080, 0, 0, 304, 540]]);
    expect(steps.map(({ size }) => size[1])).toEqual([540, 270, 135, 68, 34, 68, 135, 270]);
    expect(calls.filter(([name]) => name === 'rect')).toEqual([['rect', 0, 0, 1080, 420], ['rect', 0, 1500, 1080, 420]]);
    expect(calls.find(([name]) => name === 'drawImage')).toEqual(['drawImage', 0, 0, 1080, 1920]);
  });
});
