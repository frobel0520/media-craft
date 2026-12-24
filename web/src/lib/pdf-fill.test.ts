// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { layoutFilled, pictureKey, reshapeFilled, toStamps, writeDate, type Filled } from './pdf-fill';

const sheet = { width: 600, height: 800 };
/** 測試環境量不到字寬，每個字當成和字級一樣寬。 */
const text = (patch: Partial<Extract<Filled, { kind: 'text' }>> = {}): Filled => ({ id: 1, page: 0, color: '#000000', kind: 'text', text: '王小明', size: 12, x: 100, y: 200, ...patch });

beforeAll(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

it('writes dates the way forms in Taiwan ask for them', () => {
  const day = new Date(2026, 2, 5);
  expect((['slash', 'words', 'roc-words', 'roc-slash'] as const).map((format) => writeDate(format, day)))
    .toEqual(['2026/03/05', '2026 年 3 月 5 日', '民國 115 年 3 月 5 日', '115/03/05']);
});

describe('layoutFilled', () => {
  it('starts where it was put and grows to the right', () => {
    expect(layoutFilled(text(), sheet)).toEqual({ fontSize: 12, box: { x: 100, y: 200, width: 36, height: 15 } });
    expect(layoutFilled(text({ text: '王小明\n台北' }), sheet).box.height).toBe(30);
  });

  it('moves left at the edge of the page, and only then gets smaller', () => {
    expect(layoutFilled(text({ x: 590 }), sheet)).toMatchObject({ fontSize: 12, box: { x: 564 } });
    const long = layoutFilled(text({ text: '字'.repeat(100) }), sheet);
    expect(long.fontSize).toBe(6);
    expect(long.box).toMatchObject({ x: 0, width: 600 });
  });
});

it('keeps the size when moved and changes it when a corner is pulled', () => {
  const moved = reshapeFilled(text(), { x: 10, y: 20, width: 36, height: 15 }, sheet);
  expect(moved).toMatchObject({ x: 10, y: 20, size: 12 });
  expect(reshapeFilled(text(), { x: 10, y: 20, width: 72, height: 30 }, sheet)).toMatchObject({ size: 24 });
});

it('stores one picture for marks that look the same', async () => {
  const context = { scale: () => undefined, translate: () => undefined, save: () => undefined, restore: () => undefined, beginPath: () => undefined, moveTo: () => undefined, lineTo: () => undefined, stroke: () => undefined, measureText: () => ({ width: 100 }) };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
  HTMLCanvasElement.prototype.toBlob = (done) => done({ arrayBuffer: async () => new ArrayBuffer(1) } as Blob);
  const check = (id: number, x: number, color = '#000000'): Filled => ({ id, page: id % 2, color, kind: 'check', box: { x, y: 50, width: 14, height: 14 } });
  const { images, stamps } = await toStamps([check(1, 10), check(2, 300), check(3, 10, '#d32f2f')], () => sheet);
  expect(images).toHaveLength(2);
  expect(stamps.map(({ page, image }) => [page, image])).toEqual([[1, 0], [0, 0], [1, 1]]);
  // 四周多留 1 點，線條才不會被切掉。
  expect(stamps[0].x * 600).toBeCloseTo(9);
  expect(stamps[0].width * 600).toBeCloseTo(16);
  expect(pictureKey(text(), layoutFilled(text(), sheet))).not.toBe(pictureKey(text({ text: '王大明' }), layoutFilled(text({ text: '王大明' }), sheet)));
});
