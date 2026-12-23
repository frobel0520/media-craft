// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PdfEditRequest, PdfResponse } from '../lib/pdf-limits';
import { PdfSign } from './PdfSign';

const openPdfPreview = vi.hoisted(() => vi.fn());
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));
const picture = (name: string, width = 300, height = 100) => ({ png: new File(['png'], name), url: `blob:${name}`, width, height });
vi.mock('../lib/signature', async (original) => ({
  ...(await original<object>()),
  drawnSignature: async () => picture('drawn'),
  readSignature: async (file: File) => {
    if (file.name === 'broken.png') throw new Error('無法讀取這張圖片，請確認是 JPEG、PNG 或 WebP');
    return { original: picture('original', 400, 400), ink: file.name === 'clear.png' ? null : picture('ink') };
  },
}));

const requests: Array<Extract<PdfEditRequest, { type: 'stamp' }>> = [];
const saved: string[] = [];
let reply: (data: PdfResponse) => void;
let terminated = 0;
let signed = false;

beforeEach(() => {
  requests.length = saved.length = terminated = 0;
  signed = false;
  openPdfPreview.mockImplementation(async (file: File) => {
    if (file.name === 'locked.pdf') throw new Error('locked.pdf：不支援加密 PDF');
    return { pageCount: 3, signed, close: () => undefined, image: async (page: number) => ({ blob: new Blob([`${page}`]), width: 1000, height: 1400, reduced: false }) };
  });
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: PdfResponse }) => void;
    postMessage(request: (typeof requests)[number]) {
      requests.push(request);
      reply = (data) => act(() => this.onmessage!({ data }));
    }
    terminate() { terminated++; }
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.push(this.download); });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  HTMLElement.prototype.setPointerCapture = () => undefined;
  URL.createObjectURL = () => 'blob:page';
  URL.revokeObjectURL = () => undefined;
  HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
  HTMLDialogElement.prototype.close = function close() { this.open = false; };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openFile(name = 'contract.pdf') {
  const { container } = render(<PdfSign />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['pdf'], name)] } });
  if (name !== 'locked.pdf') await screen.findByAltText('第 1 頁');
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const signatures = () => screen.queryAllByRole('group', { name: /個簽名/ });
const status = () => screen.getAllByRole('status').at(-1)!.textContent;
async function chooseImage(name: string) {
  const before = signatures().length;
  fireEvent.change(screen.getByLabelText('簽名圖檔案'), { target: { files: [new File(['x'], name)] } });
  if (name !== 'broken.png') await waitFor(() => expect(signatures()).toHaveLength(before + 1));
}
const download = () => screen.getByRole<HTMLButtonElement>('button', { name: '下載 PDF' });

it('asks for a signature first, then puts the drawn one on the page', async () => {
  await openFile();
  expect(download().disabled).toBe(true);
  expect(status()).toBe('先放上簽名，再下載');
  click('手寫簽名');
  const pad = screen.getByRole('img', { name: '簽名區，還沒有簽名' });
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '放到頁面上' }).disabled).toBe(true);
  fireEvent.pointerDown(pad, { pointerId: 1, button: 0, clientX: 5, clientY: 5 });
  fireEvent.pointerMove(pad, { pointerId: 1, clientX: 40, clientY: 20 });
  fireEvent.pointerUp(pad, { pointerId: 1 });
  expect(screen.getByRole('img', { name: '簽名區，已寫 1 筆' })).toBeTruthy();
  click('放到頁面上');
  await waitFor(() => expect(signatures()).toHaveLength(1));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(status()).toBe('已放上 1 個簽名');
});

it('places signatures on several pages without piling them up, and sends where they are', async () => {
  await openFile();
  await chooseImage('me.jpg');
  click(/再放一次/);
  const [first, second] = signatures().map(({ style }) => parseFloat(style.top));
  expect(Math.abs(first - second)).toBeGreaterThan(7);
  click('下一頁');
  await screen.findByAltText('第 2 頁');
  expect(signatures()).toHaveLength(0);
  await chooseImage('clear.png');
  fireEvent.click(download());
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0].images).toHaveLength(2);
  expect(requests[0].stamps.map(({ page, image }) => [page, image])).toEqual([[0, 0], [0, 0], [1, 1]]);
  expect(requests[0].stamps[0]).toMatchObject({ x: 0.35, width: 0.3 });
  reply({ ok: true, buffer: new ArrayBuffer(8), pageCount: 3 });
  expect(saved).toEqual(['contract-signed.pdf']);
  expect(status()).toBe('已下載，共放上 3 個簽名');
});

it('can keep the paper, and remove a signature', async () => {
  await openFile();
  await chooseImage('me.jpg');
  const paper = screen.getByRole<HTMLInputElement>('checkbox', { name: /去掉白紙/ });
  expect(paper.checked).toBe(true);
  fireEvent.click(paper);
  // 原圖是正方形，框的比例跟著換，簽名才不會變形。
  const { width, height } = signatures()[0].style;
  expect((parseFloat(width) * 1000) / (parseFloat(height) * 1400)).toBeCloseTo(1);
  fireEvent.keyDown(signatures()[0], { key: 'Delete' });
  expect(signatures()).toHaveLength(0);
  expect(download().disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '移除選取的簽名' }).disabled).toBe(true);
});

it('jumps to a typed page number', async () => {
  await openFile();
  const jump = screen.getByLabelText('頁碼，共 3 頁');
  fireEvent.change(jump, { target: { value: '99' } });
  fireEvent.keyDown(jump, { key: 'Enter' });
  expect(await screen.findByAltText('第 3 頁')).toBeTruthy();
  fireEvent.change(jump, { target: { value: '' } });
  fireEvent.blur(jump);
  expect(screen.getByLabelText<HTMLInputElement>('頁碼，共 3 頁').value).toBe('3');
});

it('warns about existing digital signatures, and explains failures', async () => {
  signed = true;
  await openFile();
  expect(screen.getByText(/原本的簽章失效/)).toBeTruthy();
  await chooseImage('broken.png');
  expect((await screen.findByRole('alert')).textContent).toContain('無法讀取這張圖片');
  await chooseImage('me.jpg');
  fireEvent.click(download());
  await waitFor(() => expect(requests).toHaveLength(1));
  click('取消');
  expect(terminated).toBe(1);
  expect(status()).toBe('已取消');
  fireEvent.click(download());
  await waitFor(() => expect(requests).toHaveLength(2));
  reply({ ok: false, error: 'contract.pdf：無法讀取 PDF' });
  expect(screen.getByRole('alert').textContent).toBe('contract.pdf：無法讀取 PDF');
  cleanup();
  await openFile('locked.pdf');
  expect((await screen.findByRole('alert')).textContent).toBe('locked.pdf：不支援加密 PDF');
});
