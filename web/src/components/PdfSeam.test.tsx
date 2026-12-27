// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PdfEditRequest, PdfResponse } from '../lib/pdf-limits';
import { PdfSeam } from './PdfSeam';

const openPdfPreview = vi.hoisted(() => vi.fn());
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));
const picture = (name: string) => ({ png: new File(['png'], name), url: `blob:${name}`, width: 300, height: 300 });
vi.mock('../lib/signature', async (original) => ({
  ...(await original<object>()),
  readSignature: async (file: File) => {
    if (file.name === 'broken.png') throw new Error('無法讀取這張圖片，請確認是 JPEG、PNG 或 WebP');
    return { original: picture('original'), ink: picture('ink') };
  },
}));

const requests: Array<Extract<PdfEditRequest, { type: 'seam' }>> = [];
const saved: string[] = [];
let reply: (data: PdfResponse) => void;
let pageCount: number;

beforeEach(() => {
  requests.length = saved.length = 0;
  pageCount = 12;
  openPdfPreview.mockImplementation(async () => ({
    pageCount, signed: false, close: () => undefined, image: async (page: number) => ({ blob: new Blob([`${page}`]), width: 1190, height: 1684, scale: 2, reduced: false }),
  }));
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: PdfResponse }) => void;
    postMessage(request: (typeof requests)[number]) {
      requests.push(request);
      reply = (data) => act(() => this.onmessage!({ data }));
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

async function openFile() {
  const { container } = render(<PdfSeam />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['pdf'], 'contract.pdf')] } });
  await screen.findByAltText('第 1 頁');
}
const chooseSeal = (name = 'seal.jpg') => fireEvent.change(screen.getByLabelText('印章圖檔案'), { target: { files: [new File(['x'], name)] } });
const status = () => screen.getAllByRole('status').at(-1)!.textContent;
const download = () => screen.getByRole<HTMLButtonElement>('button', { name: '下載 PDF' });
const strip = () => document.querySelector<HTMLElement>('.pdf-seam__strip');

it('shows the pages fanned out and puts one part of the seal on each', async () => {
  await openFile();
  expect(status()).toBe('先選印章圖，或手寫簽名');
  expect(download().disabled).toBe(true);
  chooseSeal();
  await screen.findByRole('img', { name: '6 頁錯開排好，合成完整的章' });
  expect(status()).toBe('會蓋在 12 頁，分成 2 個章');
  expect(strip()!.querySelector('img')!.style.width).toBe('600%');

  fireEvent.change(screen.getByLabelText('一個章最多分給幾頁'), { target: { value: '12' } });
  expect(status()).toBe('會蓋在 12 頁合成 1 個章');
  expect(screen.getByText('第 1 到 12 頁錯開排好時')).toBeTruthy();
  fireEvent.click(download());
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0]).toMatchObject({ type: 'seam', options: { most: 12, height: 4, side: 'right', level: 50, fronts: false, inset: false } });
  reply({ ok: true, buffer: new ArrayBuffer(8), pageCount: 12 });
  expect(saved).toEqual(['contract-seam.pdf']);
  expect(status()).toBe('已下載，12 頁合成 1 個章');
});

it('leaves the back of each sheet alone when printing on both sides', async () => {
  await openFile();
  chooseSeal();
  fireEvent.click(await screen.findByLabelText('要雙面列印，只蓋在奇數頁'));
  expect(status()).toBe('會蓋在 6 頁合成 1 個章');
  expect(strip()).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '下一頁' }));
  await screen.findByAltText('第 2 頁');
  expect(strip()).toBeNull();
  expect(screen.getByText('這一頁是背面，不會蓋上章。')).toBeTruthy();
});

it('can keep the paper around the seal, and says when a picture cannot be read', async () => {
  await openFile();
  chooseSeal();
  const paper = await screen.findByLabelText<HTMLInputElement>('去掉白紙，只留印章');
  expect(paper.checked).toBe(true);
  fireEvent.click(paper);
  expect(strip()!.querySelector('img')!.getAttribute('src')).toBe('blob:original');
  chooseSeal('broken.png');
  expect((await screen.findByRole('alert')).textContent).toBe('無法讀取這張圖片，請確認是 JPEG、PNG 或 WebP');
});

it('says that a single page has no seam', async () => {
  pageCount = 1;
  await openFile();
  expect(status()).toBe('只有一頁，不需要騎縫章');
  expect(download().disabled).toBe(true);
});
