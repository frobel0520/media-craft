// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PdfLock } from '../lib/pdf-limits';
import { ContinueWith } from './ContinueButton';
import { PdfUnlock } from './PdfUnlock';
import { ToolActive } from './ToolPane';

const { readLock, runPdf } = vi.hoisted(() => ({ readLock: vi.fn(), runPdf: vi.fn() }));
vi.mock('../lib/pdf-job', () => ({ readLock, runPdf }));
const saved: string[] = [];

beforeEach(() => {
  saved.length = 0;
  readLock.mockImplementation(async ({ name }: File): Promise<PdfLock> => {
    if (name === 'broken.pdf') throw new Error('broken.pdf：無法讀取 PDF，請檢查檔案是否完整');
    return name.startsWith('plain') ? 'none' : name.startsWith('free') ? 'free' : name.startsWith('limits') ? 'limits' : 'password';
  });
  // 檔名是「密碼-其他」。
  runPdf.mockImplementation(async ({ file, password }: { file: File; password: string }) => {
    if (!file.name.startsWith('free') && !file.name.startsWith(password)) throw new Error(`${file.name}：密碼不對`);
    return { ok: true, buffer: new ArrayBuffer(3), pageCount: 12, signed: file.name.includes('signed'), limited: file.name.includes('limited') };
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.push(this.download); });
  URL.createObjectURL = () => 'blob:pdf';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const deliver = vi.fn();
async function open(...names: string[]) {
  const { container } = render(<ToolActive value><ContinueWith value={deliver}><PdfUnlock /></ContinueWith></ToolActive>);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: names.map((name) => new File(['pdf'], name)) } });
  await waitFor(() => expect(readLock).toHaveBeenCalledTimes(names.length));
  await waitFor(() => expect(screen.queryByText('取消')).toBeNull());
}
beforeEach(() => { readLock.mockClear(); runPdf.mockClear(); deliver.mockClear(); });
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const status = () => screen.getByRole('status').textContent;
const type = (value: string) => fireEvent.change(screen.getByLabelText(/^密碼/, { selector: 'input' }), { target: { value } });

it('takes the password away and hands over the file', async () => {
  await open('a1-bill.pdf');
  expect([status(), button('解除密碼').disabled]).toEqual(['請輸入密碼', true]);
  type('b2');
  fireEvent.submit(button('解除密碼').form!);
  await screen.findByText('密碼不對');
  expect(status()).toBe('1 份沒有成功，可以換密碼再試');
  type('a1');
  fireEvent.submit(button('解除密碼').form!);
  await screen.findByText('已解除');
  expect(screen.queryByText('密碼不對')).toBeNull();
  expect(screen.queryByLabelText(/^密碼/, { selector: 'input' })).toBeNull();
  expect(screen.getByText('12 頁 · 3 B')).toBeTruthy();
  fireEvent.click(button('下載 PDF'));
  expect(saved).toEqual(['a1-bill-unlocked.pdf']);
  fireEvent.click(button('接著處理'));
  expect(deliver.mock.calls[0]!.map(({ name }: File) => name)).toEqual(['a1-bill-unlocked.pdf']);
});

it('tries one password on every file, and another one on the rest', async () => {
  await open('a1-jan.pdf', 'b2-feb.pdf', 'a1-mar-signed-limited.pdf');
  type('a1');
  fireEvent.submit(button('解除密碼（3 份）').form!);
  await waitFor(() => expect(status()).toBe('已解除 2 份，1 份沒有成功，可以換密碼再試'));
  expect(screen.getByText('數位簽章會失效')).toBeTruthy();
  expect(screen.getByText(/解除後就沒有限制/)).toBeTruthy();
  expect(button('下載 2 份（ZIP）').className).toContain('btn--secondary');
  fireEvent.click(button('下載 a1-jan-unlocked.pdf'));
  type('b2');
  fireEvent.submit(button('解除密碼').form!);
  await waitFor(() => expect(status()).toBe('已解除 1 份'));
  expect(runPdf).toHaveBeenCalledTimes(4);
  fireEvent.click(button('下載全部（ZIP）'));
  await waitFor(() => expect(saved).toEqual(['a1-jan-unlocked.pdf', 'unlocked-pdf.zip']));
});

it('says which files need nothing or cannot be read', async () => {
  await open('plain.pdf', 'broken.pdf');
  expect(screen.getByRole('alert').textContent).toBe('plain.pdf：沒有密碼，不用解除\nbroken.pdf：無法讀取 PDF，請檢查檔案是否完整');
  expect(screen.queryByRole('status')).toBeNull();
});

it('does not ask for a password that was never set', async () => {
  await open('free.pdf');
  expect(screen.queryByLabelText(/^密碼/, { selector: 'input' })).toBeNull();
  fireEvent.click(button('解除密碼'));
  await screen.findByText('已解除');
});

it('explains files that only limit printing or editing', async () => {
  await open('limits.pdf');
  expect(screen.getByText(/設定限制的人用的密碼/)).toBeTruthy();
});
