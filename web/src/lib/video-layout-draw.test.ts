import { expect, it, vi } from 'vitest';
import { mixSounds } from './video-compose';
import { paintLayout, type LayoutPicture } from './video-layout-draw';
import type { LayoutPlan } from './video-layout-plan';

function fakeContext() {
  const calls: string[] = [];
  const note = (name: string) => (...args: unknown[]) => void calls.push([name, ...args].join(' '));
  return {
    calls,
    context: {
      fillRect: note('fillRect'), save: note('save'), restore: note('restore'), beginPath: () => undefined, clip: note('clip'), fill: () => undefined,
      rect: note('rect'), roundRect: note('roundRect'), fillText: note('fillText'), measureText: (text: string) => ({ width: text.length * 20 }), font: '',
    } as unknown as CanvasRenderingContext2D,
  };
}
const plan: LayoutPlan = {
  width: 1000, height: 500,
  cells: [{ x: 0, y: 0, width: 1000, height: 500, radius: 0, fit: 'contain' }, { x: 700, y: 300, width: 200, height: 200, radius: 100, fit: 'cover' }],
};
const picture = (width: number, height: number, label = '') => ({ size: { width, height }, draw: vi.fn<LayoutPicture['draw']>(), label });

it('draws each picture whole and lets the cell cut it', () => {
  const { context, calls } = fakeContext();
  const [main, small] = [picture(500, 500), picture(400, 200)];
  paintLayout(context, plan, [main, small], '#000');
  expect(main.draw.mock.calls[0]![1]).toEqual({ x: 250, y: 0, width: 500, height: 500 });
  expect(small.draw.mock.calls[0]![1]).toEqual({ x: 600, y: 300, width: 400, height: 200 });
  expect(calls).toContain('roundRect 700 300 200 200 100');
});

it('puts the label on the picture, not on the empty side', () => {
  const { context, calls } = fakeContext();
  paintLayout(context, plan, [picture(500, 500, '前'), { size: null, draw: vi.fn(), label: '後' }], '#000');
  const labels = calls.filter((call) => call.startsWith('fillText'));
  // 畫面從 250 開始；已經播完收起來的那部不畫文字。
  expect(labels).toHaveLength(1);
  expect(Number(labels[0]!.split(' ')[2])).toBeGreaterThan(250);
});

it('adds sounds together with their own volumes', () => {
  const sound = (value: number) => [new Float32Array([value, value]), new Float32Array([-value, 0])] as [Float32Array, Float32Array];
  const [left, right] = mixSounds([{ sound: sound(0.5), volume: 1 }, { sound: sound(0.25), volume: 0.5 }]);
  expect([...left]).toEqual([0.625, 0.625]);
  expect([...right]).toEqual([-0.625, 0]);
});
