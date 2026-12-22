// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { SvgSettings } from '../lib/svg-settings';
import type { SvgCleanReport } from '../types';
import { SvgWorkbench } from './SvgWorkbench';

const report = (outputBytes: number): SvgCleanReport => ({
  inputBytes: 100,
  outputBytes,
  removedActive: 0,
  removedExternal: 0,
  removedMetadata: 0,
  hasViewBox: true,
});

beforeEach(() => {
  let count = 0;
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => `blob:${++count}`), revokeObjectURL: vi.fn() }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function addSvg() {
  const file = new File(['<svg/>'], 'icon.svg', { type: 'image/svg+xml' });
  file.arrayBuffer = async () => new TextEncoder().encode('<svg/>').slice().buffer;
  fireEvent.change(document.querySelector('#svg-file-picker')!, { target: { files: [file] } });
}

it('reprocesses files with the changed option and shows gzip sizes', async () => {
  const cleanSvg = vi.fn(async (_: ArrayBuffer, settings: SvgSettings) => ({
    buffer: new ArrayBuffer(8),
    report: report(settings.decimals === null ? 90 : 40),
  }));
  render(<SvgWorkbench wasmReady cleanSvg={cleanSvg} buildZip={vi.fn()} />);
  addSvg();
  await screen.findByText(/輸出 90 B/);
  expect(screen.getByText(/^gzip /)).toBeTruthy();

  fireEvent.change(screen.getByLabelText('座標精度'), { target: { value: '2' } });
  await screen.findByText(/輸出 40 B/);
  expect(cleanSvg.mock.lastCall?.[1]).toEqual({
    collapseWhitespace: true,
    dropRootSize: false,
    dropDescriptions: false,
    decimals: 2,
  });
});

it('ignores results from an older setting that finish late', async () => {
  const finish: Array<(value: { buffer: ArrayBuffer; report: SvgCleanReport }) => void> = [];
  const cleanSvg = vi.fn(() => new Promise<{ buffer: ArrayBuffer; report: SvgCleanReport }>((resolve) => finish.push(resolve)));
  render(<SvgWorkbench wasmReady cleanSvg={cleanSvg} buildZip={vi.fn()} />);
  addSvg();
  await waitFor(() => expect(finish).toHaveLength(1));
  fireEvent.click(screen.getByLabelText(/移除標題與說明/));
  await waitFor(() => expect(finish).toHaveLength(2));
  finish[1]({ buffer: new ArrayBuffer(8), report: report(50) });
  await screen.findByText(/輸出 50 B/);
  finish[0]({ buffer: new ArrayBuffer(8), report: report(99) });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByText(/輸出 99 B/)).toBeNull();
});

it('switches between the original and cleaned drawing and closes with Escape', async () => {
  const cleanSvg = vi.fn(async () => ({ buffer: new ArrayBuffer(8), report: report(90) }));
  render(<SvgWorkbench wasmReady cleanSvg={cleanSvg} buildZip={vi.fn()} />);
  addSvg();
  fireEvent.click(await screen.findByRole('button', { name: '比較 icon.svg' }));
  const original = screen.getByAltText('icon.svg 原始檔') as HTMLImageElement;
  expect(original.hidden).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: /^原始檔/ }));
  expect(original.hidden).toBe(false);
  expect((screen.getByAltText('icon.svg 清理後') as HTMLImageElement).hidden).toBe(true);
  fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('gives files with the same name different names in the ZIP', async () => {
  const cleanSvg = async () => ({ buffer: new ArrayBuffer(8), report: report(50) });
  const buildZip = vi.fn(async (_files: Array<{ name: string }>) => new ArrayBuffer(1));
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  render(<SvgWorkbench wasmReady cleanSvg={cleanSvg} buildZip={buildZip} />);
  addSvg();
  addSvg();
  await waitFor(() => expect(screen.getAllByText(/輸出 50 B/)).toHaveLength(2));
  fireEvent.click(screen.getByRole('button', { name: /ZIP/ }));
  await waitFor(() => expect(buildZip).toHaveBeenCalled());
  const [first, second] = buildZip.mock.calls[0][0].map(({ name }) => name);
  expect(second).toBe(first.replace('.svg', '-2.svg'));
});
