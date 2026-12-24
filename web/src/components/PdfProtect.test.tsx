// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PdfEditRequest, PdfEditResponse } from '../lib/pdf-limits';
import { PdfProtect } from './PdfProtect';

const openPdfPreview = vi.hoisted(() => vi.fn());
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));

const requests: PdfEditRequest[] = [];
const saved: string[] = [];
let reply: (data: PdfEditResponse) => void;
let terminated = 0;

beforeEach(() => {
  requests.length = saved.length = terminated = 0;
  openPdfPreview.mockImplementation(async (file: File) => {
    if (file.name === 'locked.pdf') throw new Error('locked.pdf：不支援加密 PDF');
    return { pageCount: 3, signed: file.name === 'signed.pdf', close: () => undefined };
  });
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: PdfEditResponse }) => void;
    postMessage(request: PdfEditRequest) {
      requests.push(request);
      reply = (data) => act(() => this.onmessage!({ data }));
    }
    terminate() { terminated++; }
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.push(this.download); });
  URL.createObjectURL = () => 'blob:pdf';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openFile(name = 'contract.pdf') {
  const { container } = render(<PdfProtect />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['pdf'], name)] } });
  if (name === 'locked.pdf') await screen.findByRole('alert');
  else await screen.findByLabelText('密碼');
}
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => screen.getByRole<HTMLButtonElement>('button', { name: '下載 PDF' });
const status = () => screen.getByRole('status').textContent;

it('asks for the password twice before it encrypts and downloads', async () => {
  await openFile();
  expect([status(), save().disabled]).toEqual(['請輸入密碼', true]);
  type('密碼', 'Abc-123_xyz!');
  expect([status(), save().disabled]).toEqual(['請再輸入一次密碼', true]);
  type('再輸入一次', 'Abc-1');
  expect(status()).toBe('請再輸入一次密碼');
  type('再輸入一次', 'Abc-2');
  expect([status(), screen.getByLabelText('再輸入一次').getAttribute('aria-invalid')]).toEqual(['兩次輸入的密碼不一樣', 'true']);
  fireEvent.submit(save().form!);
  expect(requests).toEqual([]);

  type('再輸入一次', 'Abc-123_xyz!');
  expect(save().disabled).toBe(false);
  fireEvent.click(save());
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0]).toMatchObject({ type: 'protect', password: 'Abc-123_xyz!', file: { name: 'contract.pdf' } });
  reply({ ok: null, done: 50, total: 100 });
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50');
  reply({ ok: true, buffer: new ArrayBuffer(8), pageCount: 3 });
  expect([status(), saved]).toEqual(['已下載，打開時要輸入密碼', ['contract-protected.pdf']]);
  // 其他工具打不開加密的檔案。
  expect(screen.queryByRole('button', { name: '接著處理' })).toBeNull();

  type('密碼', 'another-Pass9');
  expect(status()).toBe('兩次輸入的密碼不一樣');
});

it('hides the password unless asked, and explains what is wrong with it', async () => {
  await openFile();
  const input = screen.getByLabelText<HTMLInputElement>('密碼');
  expect([input.type, input.autocomplete]).toEqual(['password', 'new-password']);
  fireEvent.click(screen.getByLabelText('顯示密碼'));
  expect([input.type, screen.getByLabelText<HTMLInputElement>('再輸入一次').type]).toEqual(['text', 'text']);

  type('密碼', '我的密碼');
  type('再輸入一次', '我的密碼');
  expect(screen.getByRole('alert').textContent).toBe('密碼只能用半形的英文、數字與符號，不能有空格');
  expect([status(), save().disabled]).toEqual(['請更換密碼', true]);

  type('密碼', '19900101');
  expect(screen.getByText(/很快就會被試出來/)).toBeTruthy();
  type('再輸入一次', '19900101');
  expect(save().disabled).toBe(false);
  type('密碼', 'correct-horse7');
  expect(screen.queryByText(/很快就會被試出來/)).toBeNull();
});

it('can be cancelled, and reports what went wrong', async () => {
  await openFile('signed.pdf');
  expect(screen.getByText(/加上密碼後簽章會失效/)).toBeTruthy();
  type('密碼', 'correct-horse7');
  type('再輸入一次', 'correct-horse7');
  fireEvent.click(save());
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect([status(), terminated]).toEqual(['已取消', 1]);
  fireEvent.click(save());
  await vi.waitFor(() => expect(requests).toHaveLength(2));
  reply({ ok: false, error: 'signed.pdf：檔案有一部分損壞，不能加密碼' });
  expect(screen.getByRole('alert').textContent).toBe('signed.pdf：檔案有一部分損壞，不能加密碼');
  expect(saved).toEqual([]);
});

it('says so when the file is already encrypted', async () => {
  await openFile('locked.pdf');
  expect(screen.getByRole('alert').textContent).toBe('locked.pdf：不支援加密 PDF');
});
