// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FEATURES } from '../lib/features';
import * as pdf from '../lib/label-pdf';
import * as save from '../lib/save-file';
import LabelWorkbench from './LabelWorkbench';
import { CurrentEntry, entryFor } from './ToolPane';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const open = (title: string) => render(<CurrentEntry value={entryFor(FEATURES.find((feature) => feature.title === title)!)}><LabelWorkbench /></CurrentEntry>);
const status = () => screen.getByRole('status').textContent;
const write = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const download = () => screen.getByRole<HTMLButtonElement>('button', { name: '下載 PDF' });

it('fills the sheet for one kind and prints one of each for several', () => {
  open('QR Code 貼紙');
  expect(status()).toBe('請輸入 QR Code 的內容');
  expect(download().disabled).toBe(true);
  write(/^QR Code 的內容/, 'https://example.com | 線上菜單');
  expect(status()).toBe('共 24 張，1 頁');
  write(/^QR Code 的內容/, 'https://example.com/1\nhttps://example.com/2');
  expect(status()).toBe('共 2 張，1 頁');
  write(/^每種幾張/, '20');
  expect(status()).toBe('共 40 張，2 頁');
  write(/^從第幾格開始/, '10');
  expect(status()).toBe('共 40 張，3 頁');
  fireEvent.change(screen.getByRole('combobox', { name: '數量' }), { target: { value: 'fill' } });
  expect(status()).toBe('共 15 張，1 頁');
});

it('shows wrong lines and still prints the others', () => {
  open('條碼貼紙');
  fireEvent.change(screen.getByRole('combobox', { name: '條碼種類' }), { target: { value: 'ean13' } });
  write(/^條碼的內容/, '471234567890 | 果醬\n12');
  expect(screen.getByRole('alert').textContent).toMatch(/^第 2 行：/);
  expect(download().disabled).toBe(false);
});

it('adds serial numbers below what is already there', () => {
  open('姓名貼與編號貼紙');
  write(/^要印的字/, '封面\n');
  write(/^編號前面的字/, 'A-');
  write(/^要幾個/, '3');
  fireEvent.click(screen.getByRole('button', { name: '加入' }));
  expect(screen.getByLabelText<HTMLTextAreaElement>(/^要印的字/).value).toBe('封面\nA-001\nA-002\nA-003');
  expect(status()).toBe('共 4 張，1 頁');
});

it('hides what a label printer does not need and starts custom sizes from the chosen sheet', () => {
  open('姓名貼與編號貼紙');
  write(/^要印的字/, '甲\n乙');
  const sheets = screen.getByRole('combobox', { name: '貼紙規格' });
  fireEvent.change(sheets, { target: { value: 'roll-0' } });
  expect(status()).toBe('共 2 張，2 頁');
  expect(screen.queryByLabelText(/^從第幾格開始/)).toBeNull();
  expect(screen.queryByRole('checkbox', { name: /框線/ })).toBeNull();
  fireEvent.change(sheets, { target: { value: 'a4-6' } });
  fireEvent.change(sheets, { target: { value: 'custom' } });
  expect(screen.getByLabelText<HTMLInputElement>('貼紙寬（公釐）').value).toBe('63.5');
  write(/^一排幾張/, '4');
  expect(within(screen.getByRole('region', { name: '規格與數量' })).getByRole('alert').textContent).toMatch(/比紙還寬/);
  expect(download().disabled).toBe(true);
});

it('makes the PDF with the chosen settings', async () => {
  const saved = vi.spyOn(save, 'saveFile').mockImplementation(() => {});
  const made = new File(['x'], 'qr-code-labels.pdf');
  const make = vi.spyOn(pdf, 'makeLabelPdf').mockResolvedValue(made);
  open('QR Code 貼紙');
  write(/^QR Code 的內容/, 'https://example.com');
  fireEvent.click(screen.getByRole('checkbox', { name: /印出框線/ }));
  write(/^往右移/, '-1.5');
  await act(async () => { fireEvent.click(download()); });
  await waitFor(() => expect(saved).toHaveBeenCalledWith(made));
  expect(make.mock.calls[0]![0]).toMatchObject({ frame: true, start: 0, shift: { x: -1.5, y: 0 }, fileName: 'qr-code-labels.pdf' });
  expect(make.mock.calls[0]![0].order).toHaveLength(24);
});

it('says why when the PDF cannot be made', async () => {
  vi.spyOn(pdf, 'makeLabelPdf').mockRejectedValue(new Error('壞掉了'));
  open('QR Code 貼紙');
  write(/^QR Code 的內容/, 'https://example.com');
  await act(async () => { fireEvent.click(download()); });
  expect((await screen.findByRole('alert')).textContent).toBe('壞掉了');
});
