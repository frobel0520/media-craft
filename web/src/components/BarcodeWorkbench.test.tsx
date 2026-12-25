// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as saving from '../lib/save-file';
import BarcodeWorkbench from './BarcodeWorkbench';
import { ToolPane } from './ToolPane';

class FakeCanvas {
  constructor(public width: number, public height: number) {}
  getContext = () => ({ fillRect() {}, fillText() {} });
  convertToBlob = async ({ type }: { type: string }) => new Blob([new Uint8Array(60)], { type });
}
let saved: File[];

beforeEach(() => {
  saved = [];
  vi.stubGlobal('OffscreenCanvas', FakeCanvas);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(saving, 'saveFile').mockImplementation((file) => void saved.push(file));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const type = (name: RegExp | string, value: string) => fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const status = () => screen.getByRole('status').textContent;

it('says what is missing or wrong, then saves one barcode', async () => {
  render(<BarcodeWorkbench />);
  expect(status()).toBe('請輸入條碼的號碼');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '下載 PNG' }).disabled).toBe(true);
  type(/號碼/, '4006381333932');
  expect(screen.getByRole('alert').textContent).toBe('最後一碼應該是 1，請檢查有沒有打錯');
  type(/號碼/, '400638133393');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('img', { name: '4006381333931 的條碼' })).toBeTruthy();
  expect(status()).toBe('904 × 688 px，印出來約 3.8 × 2.9 公分');
  press('下載 PNG');
  press('下載 SVG');
  await vi.waitFor(() => expect(saved.map(({ name }) => name).sort()).toEqual(['barcode-4006381333931.png', 'barcode-4006381333931.svg']));
});

it('makes several at once, skipping repeats and naming the lines that are wrong', async () => {
  render(<BarcodeWorkbench />);
  fireEvent.click(screen.getByRole('radio', { name: /貨號/ }));
  type(/內容/, 'SKU-1\n\n貨號\nSKU-2\nSKU-1');
  expect(screen.getByRole('alert').textContent).toMatch(/^第 3 行：/);
  expect(status()).toBe('2 個條碼，存成一個 ZIP');
  press('下載 SVG');
  await vi.waitFor(() => expect(saved.map(({ name }) => name)).toEqual(['barcodes.zip']));
  type(/內容/, Array.from({ length: 101 }, (_, index) => `A${index}`).join('\n'));
  expect(screen.getByRole('alert').textContent).toBe('一次最多 100 個，目前 101 個');
});

it('opens on the invoice carrier from the home page', () => {
  render(<ToolPane active entry={{ mode: 'carrier' }}><BarcodeWorkbench /></ToolPane>);
  type('手機條碼', '/abc+123');
  expect(screen.getByRole('img', { name: '/ABC+123 的條碼' })).toBeTruthy();
});
