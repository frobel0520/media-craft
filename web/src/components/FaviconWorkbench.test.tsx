// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { buildManifest, iconSpecs, type FaviconOptions } from '../lib/favicon-kit';
import { FaviconWorkbench } from './FaviconWorkbench';

beforeEach(() => {
  let count = 0;
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${++count}`, revokeObjectURL: () => undefined }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const generate = () =>
  vi.fn(async (_: ArrayBuffer, options: FaviconOptions) => ({
    files: iconSpecs(options).map(({ name, size, type }) => ({ name, size, type, buffer: new ArrayBuffer(4) })),
    manifest: buildManifest(options),
    zip: new ArrayBuffer(4),
  }));

function choose() {
  const file = Object.assign(new File(['x'], 'logo.png', { type: 'image/png' }), { arrayBuffer: async () => new ArrayBuffer(4) });
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } });
}

it('regenerates once after a burst of edits and blocks stale downloads meanwhile', async () => {
  const run = generate();
  render(<FaviconWorkbench wasmReady generate={run} />);
  choose();
  const zip = await screen.findByRole<HTMLButtonElement>('button', { name: '下載全部（ZIP）' });
  expect(run).toHaveBeenCalledTimes(1);

  for (const value of ['小', '小店', '小店鋪']) fireEvent.change(screen.getByLabelText('網站名稱'), { target: { value } });
  expect(zip.disabled).toBe(true);
  await vi.waitFor(() => expect(zip.disabled).toBe(false));
  expect(run).toHaveBeenCalledTimes(2);
  expect(run.mock.lastCall?.[1].siteName).toBe('小店鋪');
});

it('copies the HTML, or selects it when the clipboard is blocked', async () => {
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  render(<FaviconWorkbench wasmReady generate={generate()} />);
  choose();
  fireEvent.click(await screen.findByRole('button', { name: '複製 HTML' }));
  await screen.findByText('已複製');
  const area = screen.getByLabelText<HTMLTextAreaElement>('HTML 片段內容');
  expect(writeText).toHaveBeenCalledWith(area.value);
  fireEvent.click(screen.getByRole('button', { name: '複製 HTML' }));
  await screen.findByText(/文字已選取/);
  expect(area.selectionEnd - area.selectionStart).toBe(area.value.length);
});
