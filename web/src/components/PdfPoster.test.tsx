// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PdfEditRequest, PdfRequest, PdfResponse } from '../lib/pdf-limits';
import { PdfPoster } from './PdfPoster';

const openPdfPreview = vi.hoisted(() => vi.fn());
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));

const requests: Array<PdfRequest | PdfEditRequest> = [];
const saved: string[] = [];
let answer: (data: PdfResponse) => void;
let size: { width: number; height: number };
let pageCount: number;

beforeEach(() => {
  requests.length = saved.length = 0;
  size = { width: 595, height: 842 };
  pageCount = 1;
  openPdfPreview.mockImplementation(async () => ({
    pageCount, signed: false, close: () => undefined, size: async () => size,
    image: async () => ({ blob: new Blob(['x']), width: size.width * 2, height: size.height * 2, scale: 2, reduced: false }),
  }));
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: PdfResponse }) => void;
    postMessage(request: PdfRequest) {
      requests.push(request);
      answer = (data) => act(() => this.onmessage!({ data }));
    }
    terminate() { /* 沒有要停的東西 */ }
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.push(this.download); });
  URL.createObjectURL = () => 'blob:page';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function choose(name: string, type: string) {
  const { container } = render(<PdfPoster />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], name, { type })] } });
}
const status = () => screen.getAllByRole('status').at(-1)!.textContent;
const tiles = () => [...document.querySelectorAll('.poster-tile')].map(({ textContent }) => textContent);

it('shows where the sheets are cut, and sends the same layout to print', async () => {
  choose('plan.pdf', 'application/pdf');
  await waitFor(() => expect(status()).toBe('4 張 A4（橫 2 × 直 2），成品 37 × 52.4 公分'));
  await waitFor(() => expect(tiles()).toEqual(['1-1', '1-2', '2-1', '2-2']));
  fireEvent.change(screen.getByLabelText('海報大小'), { target: { value: 'actual' } });
  expect(status()).toMatch(/成品 21 × 29.7 公分$/);
  fireEvent.change(screen.getByLabelText('海報大小'), { target: { value: 'width' } });
  fireEvent.change(screen.getByLabelText('成品寬度（公分）'), { target: { value: '100' } });
  expect(status()).toMatch(/成品 100 × 141.5 公分$/);
  fireEvent.click(screen.getByRole('button', { name: '下載 PDF' }));
  await waitFor(() => expect(requests).toHaveLength(1));
  const [request] = requests;
  if (request?.type !== 'poster') throw new Error('不是海報');
  expect(request.guides).toBe(true);
  expect(request.posters[0]!.plan.tiles).toHaveLength(tiles().length);
  answer({ ok: true, buffer: new ArrayBuffer(8), pageCount: 1 });
  expect(saved).toEqual(['plan-poster.pdf']);
});

it('turns a picture into a page first and warns when it gets coarse', async () => {
  size = { width: 750, height: 1050 };
  choose('photo.jpg', 'image/jpeg');
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0]).toMatchObject({ type: 'merge', size: 'original', inputs: [{ picture: true }] });
  answer({ ok: true, buffer: new ArrayBuffer(8), pageCount: 1 });
  await waitFor(() => expect(status()).toMatch(/^4 張 A4/));
  expect(screen.getByText(/^photo\.jpg（/)).toBeTruthy();
  expect(await screen.findByText(/放大後每英寸大約 69 點/)).toBeTruthy();
  expect(screen.queryByRole('option', { name: '照原本的大小' })).toBeNull();
  fireEvent.change(screen.getByLabelText('橫的排幾張紙'), { target: { value: '1' } });
  expect(screen.queryByText(/放大後每英寸/)).toBeNull();
});

it('prints only the chosen pages', async () => {
  pageCount = 3;
  choose('plan.pdf', 'application/pdf');
  await waitFor(() => expect(status()).toBe('3 頁共 12 張 A4'));
  fireEvent.change(screen.getByLabelText('要印哪幾頁'), { target: { value: '2' } });
  expect(status()).toMatch(/^4 張 A4/);
  expect(await screen.findByText('這一頁不會印。')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('要印哪幾頁'), { target: { value: '9' } });
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '下載 PDF' }).disabled).toBe(true);
});

it('says why a picture cannot be used', async () => {
  choose('broken.png', 'image/png');
  await waitFor(() => expect(requests).toHaveLength(1));
  answer({ ok: false, error: 'broken.png：無法讀取圖片' });
  expect((await screen.findByRole('alert')).textContent).toBe('broken.png：無法讀取圖片');
});
