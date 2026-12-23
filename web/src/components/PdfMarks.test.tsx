// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PdfEditRequest, PdfEditResponse } from '../lib/pdf-limits';
import { PdfMarks } from './PdfMarks';

const openPdfPreview = vi.hoisted(() => vi.fn());
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));

const requests: Array<Extract<PdfEditRequest, { type: 'mark' }>> = [];
const saved: string[] = [];
let reply: (data: PdfEditResponse) => void;
let terminated = 0;

beforeEach(() => {
  requests.length = saved.length = terminated = 0;
  openPdfPreview.mockImplementation(async (file: File) => ({
    pageCount: file.name === 'short.pdf' ? 1 : 5, signed: file.name === 'signed.pdf', close: () => undefined,
    image: async (page: number) => ({ blob: new Blob([`${page}`]), width: 1200, height: 1600, scale: 2, reduced: false }),
  }));
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: PdfEditResponse }) => void;
    postMessage(request: (typeof requests)[number]) {
      requests.push(request);
      reply = (data) => act(() => this.onmessage!({ data }));
    }
    terminate() { terminated++; }
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.push(this.download); });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  URL.createObjectURL = () => 'blob:page';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const choose = (container: HTMLElement, name: string) =>
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['pdf'], name)] } });
async function openFile(kind: 'number' | 'watermark', name = 'report.pdf') {
  const { container } = render(<PdfMarks kind={kind} />);
  choose(container, name);
  await screen.findByAltText('第 1 頁');
  return container;
}
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const status = () => screen.getAllByRole('status').at(-1)!.textContent;
const download = () => screen.getByRole<HTMLButtonElement>('button', { name: '下載 PDF' });
const done: PdfEditResponse = { ok: true, buffer: new ArrayBuffer(8), pageCount: 5 };

it('adds page numbers after the cover, and downloads in one click', async () => {
  await openFile('number');
  expect(status()).toBe('會加在 5 頁上');
  fill('格式', 'page-total');
  fill('位置', 'bottom-right');
  fill('從第幾頁開始加', '2');
  expect(status()).toBe('會加在 4 頁上');
  expect(screen.getByText('這一頁不會加上頁碼。')).toBeTruthy();
  fireEvent.click(download());
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0].mark).toEqual({ kind: 'number', options: { format: 'page-total', position: 'bottom-right', size: 11, from: 2, first: 1 } });
  reply({ ok: null, done: 1, total: 4 });
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('25');
  reply(done);
  expect(saved).toEqual(['report-numbered.pdf']);
  expect(status()).toBe('已下載，共 4 頁加上頁碼');
  // 改了設定，「已下載」就不再適用。
  fill('文字大小', '14');
  expect(status()).toBe('會加在 4 頁上');
});

it('starts from the first page again when another file is opened', async () => {
  const container = await openFile('number');
  fill('從第幾頁開始加', '4');
  choose(container, 'short.pdf');
  await screen.findByText(/short\.pdf（1 頁/);
  expect(status()).toBe('會加在 1 頁上');
});

it('says what is missing before a watermark can be added', async () => {
  await openFile('watermark');
  expect(download().disabled).toBe(true);
  expect(status()).toBe('請輸入浮水印文字');
  fill('浮水印文字', '草稿');
  expect(status()).toBe('會加在 5 頁上');
  fill('要加在哪幾頁', '2-9');
  expect(status()).toContain('頁碼必須在 1–5 之間');
  expect(download().disabled).toBe(true);
  fill('要加在哪幾頁', '2,4');
  expect(screen.getByText('這一頁不會加上浮水印。')).toBeTruthy();
  fireEvent.click(download());
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0].mark).toMatchObject({ kind: 'watermark', range: '2,4', options: { position: 'tile', opacity: 25, mark: { text: '草稿', shadow: false } } });
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(terminated).toBe(1);
  expect(status()).toBe('已取消');
});

it('does not start once it has been cancelled', async () => {
  await openFile('number');
  fireEvent.click(download());
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve)); });
  expect(requests).toHaveLength(0);
  expect(status()).toBe('已取消');
});

it('warns about digital signatures, and shows why it failed', async () => {
  await openFile('number', 'signed.pdf');
  expect(screen.getByText(/加上頁碼會讓原本的簽章失效/)).toBeTruthy();
  fireEvent.click(download());
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  reply({ ok: false, error: 'signed.pdf：無法讀取 PDF' });
  expect(screen.getByRole('alert').textContent).toBe('signed.pdf：無法讀取 PDF');
  expect(download().disabled).toBe(false);
});
