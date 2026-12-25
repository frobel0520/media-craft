// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Annotation } from '../lib/annotate';
import { FEATURES } from '../lib/features';
import AnnotateWorkbench from './AnnotateWorkbench';
import { CurrentEntry, entryFor } from './ToolPane';

const readPhoto = vi.hoisted(() => vi.fn());
vi.mock('../lib/retouch-canvas', async (original) => ({ ...(await original<object>()), readPhoto }));
const drawn: Array<{ items: Annotation[]; scale: number }> = [];
vi.mock('../lib/annotate', async (original) => ({
  ...(await original<object>()),
  drawAnnotations: (_: unknown, items: Annotation[], __: unknown, scale: number) => drawn.push({ items: [...items], scale }),
}));
const saved: string[] = [];

beforeEach(() => {
  drawn.length = saved.length = 0;
  readPhoto.mockResolvedValue({ type: 'image/jpeg', bitmap: { width: 4000, height: 2000, close() {} } });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function getContext(this: HTMLCanvasElement) {
    return { canvas: this, clearRect() {}, drawImage() {}, measureText: (text: string) => ({ width: text.length * 100 }) } as unknown as null;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, type) => done(new Blob(['x'], { type })));
  // 畫面上的圖片是 400 × 200。
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 400, height: 200 } as DOMRect);
  Element.prototype.setPointerCapture = () => undefined;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.push(this.download); });
  URL.createObjectURL = () => 'blob:result';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function openPhoto(title = '圖片加文字') {
  const page = (name: string) => <CurrentEntry value={entryFor(FEATURES.find((feature) => feature.title === name)!)}><AnnotateWorkbench /></CurrentEntry>;
  const { container, rerender } = render(page(title));
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'shot.jpg')] } });
  await screen.findByRole('radiogroup', { name: '要加的標註' });
  return (name: string) => rerender(page(name));
}
function drag(from: [number, number], to: [number, number], target: Element = screen.getByLabelText('標註畫布')) {
  fireEvent.pointerDown(target, { button: 0, pointerId: 1, clientX: from[0], clientY: from[1] });
  fireEvent.pointerMove(target, { pointerId: 1, clientX: to[0], clientY: to[1] });
  fireEvent.pointerUp(target, { pointerId: 1, clientX: to[0], clientY: to[1] });
}
const tool = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const type = (value: string) => fireEvent.change(screen.getByRole('textbox', { name: '文字' }), { target: { value } });
const last = () => drawn.at(-1)!;
const marks = () => screen.queryAllByRole('group', { name: /^第 \d+ 個標註/ });

it('puts text where the picture was pressed, and undoes the typing in one step', async () => {
  await openPhoto();
  drag([100, 50], [100, 50]);
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '文字' }));
  type('備');
  type('備份');
  expect(last().items).toMatchObject([{ kind: 'text', text: '備份', at: { x: 1000, y: 500 }, size: 160, style: 'outline' }]);
  click('移到下方');
  expect(last().items).toMatchObject([{ at: { x: 2000, y: 2000 - 60 - 108 } }]);
  click('復原');
  click('復原');
  expect(last().items).toEqual([]);
  click('重做');
  // 刪光文字就是移除，不留下看不見的標註。
  type('');
  expect(marks()).toHaveLength(0);
  type('重來');
  expect(last().items).toMatchObject([{ text: '重來', at: { x: 1000, y: 500 } }]);
});

it('draws an arrow from on top of text, and moves only what is selected', async () => {
  await openPhoto();
  type('看這裡');
  tool('箭頭');
  drag([200, 100], [300, 150]);
  expect(last().items).toMatchObject([{ kind: 'text', at: { x: 2000, y: 1000 } }, { kind: 'arrow', from: { x: 2000, y: 1000 }, to: { x: 3000, y: 1500 } }]);
  // 剛畫好的箭頭可以直接拖曳。
  drag([250, 125], [260, 125]);
  expect(last().items[1]).toMatchObject({ from: { x: 2100 }, to: { x: 3100 } });
  drag([0, 0], [10, 0], screen.getByRole('button', { name: /^箭頭尖端/ }));
  expect(last().items[1]).toMatchObject({ from: { x: 2100 }, to: { x: 3200 } });
  // 沒有拉開只會選取，不會多一個看不見的箭頭。
  drag([200, 100], [201, 100]);
  expect(marks()).toHaveLength(2);
});

it('changes the selected mark only, and keeps the look for the next one', async () => {
  await openPhoto();
  tool('方框');
  drag([10, 10], [60, 60]);
  fireEvent.click(screen.getByRole('radio', { name: '藍色' }));
  drag([100, 10], [160, 60]);
  expect(last().items).toMatchObject([{ kind: 'box', color: '#1a73e8', box: { x: 100, y: 100, width: 500, height: 500 } }, { color: '#1a73e8' }]);
  fireEvent.click(screen.getByRole('radio', { name: '黑色' }));
  fireEvent.change(screen.getByRole('slider', { name: /線條粗細/ }), { target: { value: '2' } });
  expect(last().items.map(({ color, size }) => [color, size])).toEqual([['#1a73e8', 16], ['#000000', 40]]);
});

it('draws freehand over other marks, and selects a stroke to delete it', async () => {
  await openPhoto();
  tool('方框');
  drag([10, 10], [60, 60]);
  tool('螢光筆');
  drag([10, 30], [200, 30]);
  expect(last().items).toMatchObject([{ kind: 'box' }, { kind: 'marker', points: [{ x: 100, y: 300 }, { x: 2000, y: 300 }] }]);
  tool('選取');
  drag([100, 30], [100, 80]);
  expect(last().items[1]).toMatchObject({ points: [{ x: 100, y: 800 }, { x: 2000, y: 800 }] });
  click('刪除');
  expect(last().items).toMatchObject([{ kind: 'box' }]);
});

it('works from the keyboard and saves at full size', async () => {
  await openPhoto();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '下載 JPEG' }).disabled).toBe(true);
  tool('箭頭');
  click('加入箭頭');
  expect(document.activeElement).toBe(marks()[0]);
  fireEvent.keyDown(marks()[0], { key: 'ArrowRight' });
  fireEvent.keyDown(screen.getByRole('button', { name: /^箭頭起點/ }), { key: 'ArrowUp', shiftKey: true });
  expect(last().items).toMatchObject([{ from: { x: 1740, y: 900 }, to: { x: 2340, y: 700 } }]);
  click('下載 JPEG');
  await vi.waitFor(() => expect(saved).toEqual(['shot-annotated.jpg']));
  expect(last().scale).toBe(1);
  fireEvent.keyDown(marks()[0], { key: 'Delete' });
  expect(marks()).toHaveLength(0);
});

it('starts with an arrow for screenshots, and keeps what is drawn when switching to text', async () => {
  const switchTo = await openPhoto('截圖標註');
  drag([20, 20], [120, 80]);
  expect(last().items).toMatchObject([{ kind: 'arrow' }]);
  switchTo('圖片加文字');
  expect(screen.getByRole('radio', { name: '文字' }).getAttribute('aria-checked')).toBe('true');
  expect(last().items).toMatchObject([{ kind: 'arrow' }]);
});
