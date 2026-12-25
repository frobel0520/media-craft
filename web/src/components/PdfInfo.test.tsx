// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { FunctionComponent } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FEATURES } from '../lib/features';
import type { PdfEditRequest, PdfInfo as Info, PdfInfoRequest } from '../lib/pdf-limits';
import { PdfFlatten } from './PdfFlatten';
import { PdfInfo } from './PdfInfo';
import { CurrentEntry, entryFor } from './ToolPane';

const openPdfPreview = vi.hoisted(() => vi.fn());
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));

const INFO: Info = {
  texts: { title: '合約', author: '王小明', subject: '', keywords: '' }, rows: [{ label: '製作的軟體', value: 'Writer 9' }],
  attachments: ['名單.csv'], fields: 3, notes: 4, bare: 1,
};
const requests: PdfEditRequest[] = [];
const saved: string[] = [];
let found: Info | string;

beforeEach(() => {
  requests.length = saved.length = 0;
  found = INFO;
  openPdfPreview.mockImplementation(async () => ({ pageCount: 3, signed: false, close: () => undefined }));
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: unknown }) => void;
    postMessage(request: PdfEditRequest | PdfInfoRequest) {
      if (request.type !== 'read-info') requests.push(request);
      const data = request.type !== 'read-info' ? { ok: true, buffer: new ArrayBuffer(4), pageCount: 3 }
        : typeof found === 'string' ? { ok: false, error: found } : { ok: true, info: found };
      queueMicrotask(() => act(() => this.onmessage!({ data })));
    }
    terminate() {}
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

async function open(Tool: FunctionComponent) {
  const { container } = render(<Tool />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['pdf'], 'contract.pdf')] } });
  if (typeof found === 'string') await screen.findByText(found);
  else await screen.findByRole('region', { name: /^(文件資訊|固定表單與註解)$/ });
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
async function download(message: string | RegExp) {
  fireEvent.click(button('下載 PDF'));
  await screen.findByText(message);
}

it('changes the author, and only allows a download when something is different', async () => {
  await open(PdfInfo);
  expect(field('作者').value).toBe('王小明');
  expect(screen.getByText('Writer 9')).toBeTruthy();
  expect(screen.getByText(/夾帶了 1 個附件，不會清除：名單.csv/)).toBeTruthy();
  fireEvent.change(field('作者'), { target: { value: '王小明 ' } });
  expect(button('下載 PDF').disabled).toBe(true);
  fireEvent.change(field('作者'), { target: { value: '李四' } });
  await download('已下載');
  expect(requests[0]).toMatchObject({ type: 'info', texts: { title: '合約', author: '李四', subject: '', keywords: '' }, wipe: false });
  expect(saved).toEqual(['contract-info.pdf']);
});

it('clears everything, and can put it back before the download', async () => {
  await open(PdfInfo);
  fireEvent.click(button('清除全部資訊'));
  expect(field('標題').value).toBe('');
  expect(screen.getByRole('heading', { name: '下載時會清除' })).toBeTruthy();
  fireEvent.click(button('還原'));
  expect(field('標題').value).toBe('合約');
  expect(button('下載 PDF').disabled).toBe(true);
  fireEvent.click(button('清除全部資訊'));
  fireEvent.change(field('標題'), { target: { value: '新標題' } });
  await download('已下載，原本的資訊都清除了');
  expect(requests[0]).toMatchObject({ texts: { title: '新標題', author: '' }, wipe: true });
  expect(saved).toEqual(['contract-clean.pdf']);
});

it('says when there is nothing to clear, or the file cannot be read', async () => {
  found = { ...INFO, texts: { title: '', author: '', subject: '', keywords: '' }, rows: [], attachments: [] };
  await open(PdfInfo);
  expect(screen.getByText('這份 PDF 沒有作者、軟體等資訊。')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '清除全部資訊' })).toBeNull();
  cleanup();
  found = 'contract.pdf：無法讀取 PDF，請檢查檔案是否完整';
  await open(PdfInfo);
  expect(button('下載 PDF').disabled).toBe(true);
});

it('fixes the form and the notes', async () => {
  await open(PdfFlatten);
  expect(screen.getByText('3 個欄位會固定，3 個註解會固定')).toBeTruthy();
  expect(screen.getByText(/有 1 個註解沒有存下外觀，會維持原樣/)).toBeTruthy();
  await download('已下載，不能再改了');
  expect(requests[0]).toMatchObject({ type: 'flatten', options: { fields: true, notes: 'fix' } });
  expect(saved).toEqual(['contract-flat.pdf']);
});

it('removes the notes only', async () => {
  await open(PdfFlatten);
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'keep' } });
  expect(button('下載 PDF').disabled).toBe(true);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'remove' } });
  expect(screen.getByText('4 個註解會移除')).toBeTruthy();
  await download('已下載，註解都移除了');
  expect(requests[0]).toMatchObject({ options: { fields: false, notes: 'remove' } });
  expect(saved).toEqual(['contract-no-comments.pdf']);
});

it('says when there is nothing to fix', async () => {
  found = { ...INFO, fields: 0, notes: 0, bare: 0 };
  await open(PdfFlatten);
  expect(screen.getByText('這份 PDF 沒有表單欄位，也沒有註解，不用固定。')).toBeTruthy();
  expect(button('下載 PDF').disabled).toBe(true);
});

it('only removes the notes when that is what was asked for, and leaves the form alone', async () => {
  const start = (title: string) => entryFor(FEATURES.find((feature) => feature.title === title)!);
  const Remove = () => <CurrentEntry value={entry}><PdfFlatten /></CurrentEntry>;
  let entry = start('移除 PDF 註解');
  await open(Remove);
  expect(screen.getByText('4 個註解會移除')).toBeTruthy();
  await download('已下載，註解都移除了');
  expect(requests[0]).toMatchObject({ options: { fields: false, notes: 'remove' } });
  cleanup();
  found = { ...INFO, notes: 0, bare: 0 };
  await open(Remove);
  expect(screen.getByText('這份 PDF 沒有註解，不用移除。')).toBeTruthy();
  expect(button('下載 PDF').disabled).toBe(true);
  cleanup();
  entry = start('PDF 固定表單與註解');
  await open(Remove);
  expect(screen.getByText('3 個欄位會固定')).toBeTruthy();
});
