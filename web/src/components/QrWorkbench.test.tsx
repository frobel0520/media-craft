// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as saving from '../lib/save-file';
import QrWorkbench from './QrWorkbench';

class FakeCanvas {
  constructor(public width: number, public height: number) {}
  getContext = () => ({ fillRect() {}, drawImage() {} });
  convertToBlob = async ({ type }: { type: string }) => new Blob([`${this.width}x${this.height}`], { type });
}

let saved: File[];

beforeEach(() => {
  saved = [];
  vi.stubGlobal('OffscreenCanvas', FakeCanvas);
  vi.stubGlobal('createImageBitmap', async () => ({ width: 200, height: 100, close() {} }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(saving, 'saveFile').mockImplementation((file) => void saved.push(file));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const type = (label: string, value: string) => fireEvent.change(screen.getByRole('textbox', { name: label }), { target: { value } });
const press = (name: RegExp | string) => fireEvent.click(screen.getByRole('button', { name }));
const disabled = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name }).disabled;

it('says what is missing, then saves PNG and SVG', async () => {
  render(<QrWorkbench />);
  expect(disabled('下載 PNG') && disabled('下載 SVG') && disabled('接著處理')).toBe(true);
  expect(screen.getByRole('region', { name: '操作' }).textContent).toContain('請輸入網址或文字');

  type('網址或文字', 'https://example.com');
  expect(screen.getByRole('img', { name: 'QR Code 預覽' })).toBeTruthy();
  expect(screen.getByText('1023 × 1023 px')).toBeTruthy();
  press('下載 PNG');
  press('下載 SVG');
  await vi.waitFor(() => expect(saved.map(({ name }) => name).sort()).toEqual(['qr-code.png', 'qr-code.svg']));
  expect(await saved.find(({ type }) => type === 'image/png')!.text()).toBe('1023x1023');
});

it('offers to complete an address that phones would not open', () => {
  render(<QrWorkbench />);
  type('網址或文字', 'example.com');
  press('加上 https://');
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: '網址或文字' }).value).toBe('https://example.com');
  expect(screen.queryByRole('button', { name: '加上 https://' })).toBeNull();
});

it('keeps what was typed in each kind', () => {
  render(<QrWorkbench />);
  type('網址或文字', 'hello');
  fireEvent.click(screen.getByRole('radio', { name: /Wi-Fi/ }));
  expect(disabled('下載 PNG')).toBe(true);
  type('Wi-Fi 名稱', 'Home');
  type('密碼', '12345678');
  expect(disabled('下載 PNG')).toBe(false);
  fireEvent.change(screen.getByRole('combobox', { name: '加密方式' }), { target: { value: 'nopass' } });
  expect(screen.queryByRole('textbox', { name: '密碼' })).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: /網址或文字/ }));
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: '網址或文字' }).value).toBe('hello');
});

it('turns the error correction up while there is a logo', async () => {
  render(<QrWorkbench />);
  type('網址或文字', 'https://example.com');
  const level = () => screen.getByRole<HTMLSelectElement>('combobox', { name: '容錯' });
  expect([level().value, level().disabled]).toEqual(['M', false]);
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'logo.png', { type: 'image/png' })] } });
  expect(await screen.findByText('logo.png · 200 × 100')).toBeTruthy();
  expect([level().value, level().disabled]).toEqual(['H', true]);
  press('移除 logo.png');
  expect([level().value, level().disabled]).toEqual(['M', false]);
});

it('explains when the text is too long, and warns when it is dense', () => {
  render(<QrWorkbench />);
  type('網址或文字', 'a'.repeat(500));
  expect(screen.getByText(/圖案會很密/)).toBeTruthy();
  type('網址或文字', '字'.repeat(1300));
  expect(screen.getAllByText('內容太長，放不進 QR Code，請縮短').length).toBeGreaterThan(0);
  expect(disabled('下載 PNG')).toBe(true);
});
