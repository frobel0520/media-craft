// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PdfCompressRequest, PdfCompressResponse, PdfFit } from '../lib/pdf-limits';
import { PdfCompress } from './PdfCompress';

const openPdfPreview = vi.hoisted(() => vi.fn());
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));

const requests: PdfCompressRequest[] = [];
let reply: (data: PdfCompressResponse) => void;
let terminated = 0;
const revoked: string[] = [];

beforeEach(() => {
  requests.length = revoked.length = terminated = 0;
  openPdfPreview.mockImplementation(async (file: File) => {
    if (file.name === 'locked.pdf') throw new Error('locked.pdf：不支援加密 PDF');
    return { pageCount: 3, close: () => undefined, image: async (page: number) => ({ blob: new Blob([`${page}`]), width: 100, height: 200, reduced: false }) };
  });
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: PdfCompressResponse }) => void;
    postMessage(request: PdfCompressRequest) {
      requests.push(request);
      reply = (data) => act(() => this.onmessage!({ data }));
    }
    terminate() { terminated++; }
  });
  URL.createObjectURL = () => 'blob:result';
  URL.revokeObjectURL = (url) => { revoked.push(url); };
  HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
  HTMLDialogElement.prototype.close = function close() { this.open = false; };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openFile(name = 'scan.pdf') {
  const { container } = render(<PdfCompress />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File([new Uint8Array(1000)], name)] } });
  if (name !== 'locked.pdf') await screen.findByRole('radiogroup', { name: '壓縮程度' });
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const status = () => screen.getByRole('status').textContent;
const done = (size: number, signed = false, fit: PdfFit | null = null): PdfCompressResponse => ({ ok: true, buffer: new ArrayBuffer(size), pageCount: 3, signed, fit });

it('compresses at the chosen level, shows the saving, and offers the download', async () => {
  await openFile();
  fireEvent.click(screen.getByRole('radio', { name: /檔案最小/ }));
  click('壓縮 PDF');
  expect(requests[0]).toMatchObject({ type: 'compress', goal: 'small', file: { name: 'scan.pdf' } });
  reply({ ok: null, done: 1, total: 4 });
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('25');
  reply(done(300));
  expect(status()).toBe('1000 B → 300 B（-70%）');
  expect(screen.getByRole('link', { name: '下載 PDF' }).getAttribute('download')).toBe('scan-compressed.pdf');
  expect(screen.queryByText(/數位簽章/)).toBeNull();

  // 改了設定，舊的結果就不能再下載。
  fireEvent.click(screen.getByRole('radio', { name: /畫質優先/ }));
  expect(screen.queryByRole('link')).toBeNull();
  expect(revoked).toEqual(['blob:result']);
});

it('does not offer a file that is no smaller, and warns about signatures', async () => {
  await openFile();
  click('壓縮 PDF');
  reply(done(1000));
  expect(status()).toContain('請直接使用原檔');
  expect(screen.queryByRole('link')).toBeNull();
  click('壓縮 PDF');
  reply(done(300, true));
  expect(screen.getByText(/壓縮後簽章會失效/)).toBeTruthy();
});

it('can be cancelled, and shows why a file cannot be used', async () => {
  await openFile();
  click('壓縮 PDF');
  click('取消');
  expect(terminated).toBe(1);
  expect(status()).toBe('已取消');
  click('壓縮 PDF');
  reply({ ok: false, error: 'scan.pdf：無法讀取 PDF' });
  expect(screen.getByRole('alert').textContent).toBe('scan.pdf：無法讀取 PDF');
  cleanup();
  await openFile('locked.pdf');
  expect((await screen.findByRole('alert')).textContent).toBe('locked.pdf：不支援加密 PDF');
});

it('compares any page before and after', async () => {
  await openFile();
  click('壓縮 PDF');
  reply(done(300));
  click('比較');
  expect(await screen.findByAltText('第 1 頁，壓縮後')).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '上一頁' }).disabled).toBe(true);
  click('下一頁');
  expect(await screen.findByAltText('第 2 頁，壓縮前')).toBeTruthy();
});

it('compresses to a size, and says when it cannot or when small print may blur', async () => {
  const { container } = render(<PdfCompress />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File([new Uint8Array(3_000_000)], 'scan.pdf')] } });
  await screen.findByRole('radiogroup', { name: '壓縮程度' });
  fireEvent.click(screen.getByRole('radio', { name: /指定大小/ }));
  click('壓縮 PDF');
  expect(requests[0].goal).toEqual({ targetBytes: 2_000_000 });
  reply(done(1_900_000, false, { reached: true, dpi: 150 }));
  expect(screen.getByRole('link', { name: '下載 PDF' })).toBeTruthy();
  expect(screen.queryByText(/小字可能看不清楚|壓不到/)).toBeNull();

  click('1 MB');
  expect(screen.queryByRole('link')).toBeNull();
  click('壓縮 PDF');
  reply(done(1_200_000, false, { reached: false, dpi: 60 }));
  expect(screen.getByText(/壓不到 1 MB，這是最小的版本/)).toBeTruthy();
  expect(screen.getByText(/約 60 dpi/)).toBeTruthy();

  // 原檔已經在上限內就不必做。
  click('5 MB');
  expect(screen.getByText(/已經在上限內/)).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '壓縮 PDF' }).disabled).toBe(true);
});
