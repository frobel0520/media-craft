// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PdfPicturesResponse } from '../lib/pdf-limits';
import type { FoundPicture } from '../lib/pdf-picture-list';
import { PdfPictures } from './PdfPictures';

const { openPdfPreview, image } = vi.hoisted(() => ({ openPdfPreview: vi.fn(), image: vi.fn() }));
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));
vi.mock('./SortableCards', () => ({ LazyThumbnail: () => null }));

const jpeg = (page: number, width = 800, height = 600): FoundPicture => ({ page, width, height, source: new ArrayBuffer(1024), clear: false });
const sheet = (page: number, source: number, width = 300, height = 200): FoundPicture => ({ page, width, height, source, clear: true });
const saved: string[] = [];
let reply: (data: PdfPicturesResponse) => Promise<void>;
let stopped: number;
const buildZip = vi.fn(async (_files: Array<{ name: string }>) => new Uint8Array([1]).buffer);

beforeEach(() => {
  saved.length = stopped = 0;
  buildZip.mockClear();
  image.mockReset().mockImplementation(async (index: number) => ({ blob: new Blob([`${index}`], { type: 'image/png' }), width: 300, height: 200, scale: 1, reduced: false }));
  openPdfPreview.mockReset().mockImplementation(async () => ({ pageCount: 1, signed: false, close: () => undefined, image }));
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: PdfPicturesResponse }) => void;
    postMessage() { reply = (data) => act(async () => this.onmessage!({ data })); }
    terminate() { stopped++; }
  });
  Blob.prototype.arrayBuffer ??= async () => new ArrayBuffer(1);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.push(this.download); });
  URL.createObjectURL = () => 'blob:picture';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const press = (name: string | RegExp) => act(async () => fireEvent.click(screen.getByRole('button', { name })));
const checks = () => screen.getAllByRole('checkbox').map((box) => (box as HTMLInputElement).checked);
async function open(...pictures: FoundPicture[]) {
  const { container } = render(<PdfPictures wasmReady buildZip={buildZip} />);
  await act(async () => { fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['pdf'], 'trip.pdf')] } }); });
  if (pictures.length) await reply({ ok: true, pageCount: 9, pictures, sheets: new ArrayBuffer(8) });
}

it('leaves icons unticked and downloads the chosen pictures', async () => {
  await open(jpeg(0), sheet(0, 0), jpeg(4, 20, 20));
  expect(checks()).toEqual([true, true, false]);
  expect(screen.getByText('1 張很小的圖示沒有勾選。')).toBeTruthy();
  expect(image).toHaveBeenCalledExactlyOnceWith(0, expect.objectContaining({ dpi: 72, clear: true, large: true }), expect.anything());
  await press('下載 2 張（ZIP）');
  expect(buildZip.mock.calls[0][0].map(({ name }) => name)).toEqual(['trip-p1-1.jpg', 'trip-p1-2.png']);
  expect(saved).toEqual(['trip-pictures.zip']);
  await press('下載 trip-p5-1.jpg');
  expect(saved.at(-1)).toBe('trip-p5-1.jpg');
  fireEvent.click(screen.getAllByRole('checkbox')[1]);
  await press('下載 JPEG');
  expect(saved.at(-1)).toBe('trip-p1-1.jpg');
});

it('ticks everything when all pictures are small', async () => {
  await open(jpeg(0, 20, 20), jpeg(1, 30, 30));
  expect(checks()).toEqual([true, true]);
});

it('tries a smaller size when the device cannot decode a picture, and reports the rest', async () => {
  image.mockRejectedValueOnce(new Error('memory')).mockResolvedValueOnce({ blob: new Blob(['s'], { type: 'image/png' }), width: 150, height: 100, scale: 0.5, reduced: true })
    .mockRejectedValue(new Error('broken'));
  await open(sheet(0, 0), sheet(1, 1), jpeg(2));
  expect(screen.getByText('1 張無法取出；1 張太大，已縮小。')).toBeTruthy();
  expect(checks()).toHaveLength(2);
});

it('can be cancelled while looking', async () => {
  await open();
  await reply({ ok: null, done: 1, total: 4 });
  await press('取消');
  expect(stopped).toBe(1);
  expect(screen.queryByRole('checkbox')).toBeNull();
});

it('explains when there is nothing to take', async () => {
  await open();
  await reply({ ok: true, pageCount: 2, pictures: [], sheets: null });
  expect(screen.getByRole('alert').textContent).toContain('PDF 轉圖片');
});
