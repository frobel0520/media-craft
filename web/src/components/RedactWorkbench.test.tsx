// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Redaction } from '../lib/redact';
import RedactWorkbench from './RedactWorkbench';

const readPhoto = vi.hoisted(() => vi.fn());
vi.mock('../lib/retouch-canvas', async (original) => ({ ...(await original<object>()), readPhoto }));
const drawn: Array<{ items: Redaction[]; scale: number }> = [];
vi.mock('../lib/redact', async (original) => ({
  ...(await original<object>()),
  drawRedactions: (_: unknown, items: Redaction[], scale: number) => drawn.push({ items: [...items], scale }),
}));

const saved: string[] = [];
const closed: string[] = [];

beforeEach(() => {
  drawn.length = saved.length = closed.length = 0;
  readPhoto.mockImplementation(async (file: File) => {
    if (file.name === 'bad.jpg') throw new Error('無法讀取這張圖片，請確認是 JPEG、PNG 或 WebP');
    return { type: 'image/jpeg', bitmap: { width: 4096, height: 2000, close: () => closed.push(file.name) } };
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function getContext(this: HTMLCanvasElement) {
    return { canvas: this, clearRect() {}, drawImage() {} } as unknown as null;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, type) => done(new Blob(['x'], { type })));
  // 畫面上的圖片是 400 × 200。
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 409.6, height: 200 } as DOMRect);
  Element.prototype.setPointerCapture = () => undefined;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.push(this.download); });
  URL.createObjectURL = () => 'blob:result';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function openPhoto(name = 'card.jpg') {
  const { container } = render(<RedactWorkbench />);
  const choose = (file: string) => fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], file)] } });
  choose(name);
  if (name !== 'bad.jpg') await screen.findByRole('radiogroup', { name: '選取方式' });
  return choose;
}
function drag(target: Element, from: [number, number], to: [number, number]) {
  fireEvent.pointerDown(target, { button: 0, pointerId: 1, clientX: from[0], clientY: from[1] });
  fireEvent.pointerMove(target, { pointerId: 1, clientX: to[0], clientY: to[1] });
  fireEvent.pointerUp(target, { pointerId: 1, clientX: to[0], clientY: to[1] });
}
const picture = () => screen.getByLabelText('圖片打碼畫布');
const boxes = () => screen.queryAllByRole('group', { name: /^第 \d+ 處/ });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const pick = (value: string) => fireEvent.change(screen.getByRole('combobox', { name: /遮蓋方式/ }), { target: { value } });
const last = () => drawn.at(-1)!;

it('previews at a smaller size, then covers the full-size picture when saving', async () => {
  await openPhoto();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '下載 JPEG' }).disabled).toBe(true);
  drag(picture(), [50, 60], [10, 20]);
  expect(last()).toEqual({ scale: 0.5, items: [{ id: 1, fill: { kind: 'color', color: '#000000' }, shape: 'box', box: { x: 100, y: 200, width: 400, height: 400 } }] });
  click('下載 JPEG');
  await vi.waitFor(() => expect(saved).toEqual(['card-redacted.jpg']));
  expect(last()).toMatchObject({ scale: 1, items: [{ id: 1 }] });
});

it('restyles only the selected box, and undoes each step', async () => {
  await openPhoto();
  drag(picture(), [10, 10], [50, 50]);
  drag(picture(), [100, 10], [150, 50]);
  pick('coarse');
  expect(last().items.map(({ fill }) => fill.kind)).toEqual(['color', 'mosaic']);
  // 沒有拉開只是取消選取，之後的設定只影響下一處。
  drag(picture(), [300, 100], [301, 100]);
  expect(boxes()).toHaveLength(2);
  pick('white');
  expect(last().items.map(({ fill }) => fill.kind)).toEqual(['color', 'mosaic']);

  drag(boxes()[0], [20, 20], [40, 20]);
  drag(boxes()[0], [40, 20], [60, 20]);
  const x = () => (last().items[0] as { box: { x: number } }).box.x;
  expect(x()).toBe(500);
  click('復原');
  expect(x()).toBe(300);
  click('復原');
  expect(x()).toBe(100);
  click('重做');
  expect(x()).toBe(300);
});

it('works from the keyboard', async () => {
  await openPhoto();
  click('加入方框');
  expect(document.activeElement).toBe(boxes()[0]);
  for (const key of ['ArrowLeft', 'ArrowLeft', 'ArrowUp']) fireEvent.keyDown(boxes()[0], { key });
  const width = screen.getByLabelText('方框寬（px）');
  fireEvent.change(width, { target: { value: '1000' } });
  fireEvent.blur(width);
  expect(last().items[0]).toMatchObject({ box: { x: 1748 - 82, y: 700 - 41, width: 1000, height: 600 } });
  // 連續的方向鍵一次就能復原。
  click('復原');
  click('復原');
  expect(last().items[0]).toMatchObject({ box: { x: 1748, y: 700 } });
  fireEvent.keyDown(boxes()[0], { key: 'Delete' });
  expect(boxes()).toHaveLength(0);
});

it('moves the focus even when the box is added the moment the picture appears', async () => {
  const { container } = render(<RedactWorkbench />);
  // 圖片一出現就按，這時上一次更新的 effect 還沒執行。
  const added = new Promise<void>((done) => {
    new MutationObserver((_, observer) => {
      const add = screen.queryByRole<HTMLButtonElement>('button', { name: '加入方框' });
      if (!add || add.disabled) return;
      observer.disconnect();
      add.click();
      done();
    }).observe(container, { childList: true, subtree: true, attributes: true });
  });
  const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  environment.IS_REACT_ACT_ENVIRONMENT = false;
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'card.jpg')] } });
  await added;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  await act(async () => undefined);
  expect(document.activeElement).toBe(boxes()[0]);
});

it('paints strokes that boxes do not get in the way of', async () => {
  await openPhoto();
  fireEvent.click(screen.getByRole('radio', { name: /塗抹/ }));
  drag(picture(), [10, 10], [50, 10]);
  expect(last().items[0]).toMatchObject({ shape: 'stroke', radius: 50, points: [{ x: 100, y: 100 }, { x: 500, y: 100 }] });
  expect(boxes()).toHaveLength(0);
  expect(screen.getByRole('status').textContent).toContain('已遮 1 處');
  click('清空');
  expect(last().items).toEqual([]);
});

it('starts over with a new picture, and explains files it cannot open', async () => {
  const choose = await openPhoto();
  drag(picture(), [10, 10], [50, 50]);
  choose('bad.jpg');
  expect((await screen.findByRole('alert')).textContent).toContain('無法讀取這張圖片');
  expect(boxes()).toHaveLength(1);
  choose('next.jpg');
  await vi.waitFor(() => expect(closed).toEqual(['card.jpg']));
  await vi.waitFor(() => expect(boxes()).toHaveLength(0));
});
