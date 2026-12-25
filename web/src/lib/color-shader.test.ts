import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ColorAdjustment } from './adjust-color';

const byProcessor: ColorAdjustment[] = [];
vi.mock('./adjust-color', async (original) => ({
  ...(await original<object>()),
  adjustCanvas: (_: unknown, value: ColorAdjustment) => byProcessor.push(value),
}));

const vivid = { brightness: 100, contrast: -100, saturation: 25, warmth: 0 };
const calls: string[] = [];
let renderer = 'ANGLE (Apple, Apple M1)';
let broken = '';

/** 只記下用到的動作；沒有列出來的方法一律成功。 */
const gl = new Proxy({} as Record<string, unknown>, {
  get: (_, key) => {
    const name = String(key);
    const known: Record<string, unknown> = {
      getExtension: () => null, getParameter: () => renderer, getProgramParameter: () => true, isContextLost: () => broken === 'lost',
      getError: () => 0, NO_ERROR: 0,
      uniform3f: (__: unknown, ...values: number[]) => calls.push(values.map((value) => value.toFixed(2)).join()),
      texImage2D: () => { if (broken === 'upload') throw new TypeError('not supported'); calls.push('upload'); },
    };
    return name in known ? known[name] : /^[A-Z_\d]+$/.test(name) ? 1 : () => ({});
  },
});
const context = {
  canvas: { width: 640, height: 360 }, save() {}, restore() {}, resetTransform() {}, drawImage: () => calls.push('draw'),
} as unknown as OffscreenCanvasRenderingContext2D;

async function colorize(...values: ColorAdjustment[]) {
  const { colorize: run } = await import('./color-shader');
  for (const value of values) run(context, value);
}

beforeEach(() => {
  vi.resetModules();
  byProcessor.length = calls.length = 0;
  renderer = 'ANGLE (Apple, Apple M1)';
  broken = '';
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => gl }) });
});
afterEach(() => vi.unstubAllGlobals());

it('hands the whole picture to the graphics card', async () => {
  await colorize(vivid);
  expect(calls).toEqual(['upload', '0.50,0.50,1.25', '1.00,1.00,1.00', 'draw']);
  expect(byProcessor).toEqual([]);
});

it('leaves the picture alone when nothing is adjusted', async () => {
  await colorize({ brightness: 0, contrast: 0, saturation: 0, warmth: 0 });
  expect([calls, byProcessor]).toEqual([[], []]);
});

it('uses the processor when there is no graphics card', async () => {
  renderer = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))';
  await colorize(vivid);
  expect([calls, byProcessor]).toEqual([[], [vivid]]);
});

it('stops trying when the browser cannot upload a canvas', async () => {
  broken = 'upload';
  await colorize(vivid);
  broken = '';
  await colorize(vivid);
  expect([calls, byProcessor]).toEqual([[], [vivid, vivid]]);
});

it('starts over after the graphics card was reset', async () => {
  await colorize(vivid);
  broken = 'lost';
  await colorize(vivid);
  broken = '';
  await colorize(vivid);
  expect(byProcessor).toEqual([vivid]);
  expect(calls.filter((call) => call === 'draw')).toHaveLength(2);
});
