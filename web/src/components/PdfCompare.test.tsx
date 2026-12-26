// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Difference } from '../lib/pdf-compare';
import type { CompareResult } from '../lib/pdf-compare-run';
import type { PdfRequest } from '../lib/pdf-limits';
import type { PdfSideBySide } from '../lib/pdf-side-by-side';
import { PdfCompare } from './PdfCompare';

const { openPdfPreview, comparePdfs, saveFile } = vi.hoisted(() => ({ openPdfPreview: vi.fn(), comparePdfs: vi.fn(), saveFile: vi.fn() }));
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview, letterWidth: () => 1 }));
vi.mock('../lib/pdf-compare-run', () => ({ comparePdfs }));
vi.mock('../lib/save-file', () => ({ saveFile }));

const mark = (page: number) => ({ page, box: { x: 10, y: 10, width: 20, height: 10 } });
const make = (difference: Partial<Difference>): Difference => ({ kind: 'changed', before: '', after: '', lead: '', tail: '', old: [], new: [], ...difference });
const FOUND: CompareResult = {
  pairs: [{ old: 0, new: 0 }, { old: 1, new: 1 }, { old: 2, new: 2 }], places: [0, 1], scanned: null,
  differences: [make({ before: '三', after: '六', lead: '為期', tail: '個月', old: [mark(0)], new: [mark(0)] }), make({ kind: 'look', old: [mark(1)], new: [mark(1)] })],
};
const requests: PdfRequest[] = [];
const closed: string[] = [];

beforeEach(() => {
  requests.length = closed.length = 0;
  openPdfPreview.mockImplementation(async (file: File) => {
    if (file.name === 'locked.pdf') throw new Error('locked.pdf：不支援加密 PDF');
    return {
      pageCount: Number(/\d+/.exec(file.name)![0]), size: async () => ({ width: 100, height: 100 }), close: () => closed.push(file.name),
      image: async () => ({ blob: new Blob(['x']), width: 100, height: 100, scale: 1 }),
    };
  });
  comparePdfs.mockImplementation(async (_old: unknown, _new: unknown, { onText }: { onText: (found: CompareResult) => void }) => { onText(FOUND); return FOUND; });
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: unknown }) => void;
    postMessage(request: PdfRequest) {
      requests.push(request);
      queueMicrotask(() => this.onmessage?.({ data: { ok: true, buffer: new ArrayBuffer(1), pageCount: 1 } }));
    }
    terminate() {}
  });
  URL.createObjectURL = () => 'blob:result';
  URL.revokeObjectURL = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
  HTMLCanvasElement.prototype.getContext = (() => ({ measureText: () => ({ width: 10 }), fillText: () => undefined })) as never;
  HTMLCanvasElement.prototype.toBlob = (done) => done(Object.assign(new Blob(['x']), { arrayBuffer: async () => new ArrayBuffer(1) }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const mock of [openPdfPreview, comparePdfs, saveFile]) mock.mockReset();
});

const pdf = (name: string, lastModified = 0) => new File(['x'], name, { type: 'application/pdf', lastModified });
function add(container: HTMLElement, ...files: File[]) {
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files } });
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const slots = () => within(screen.getByRole('region', { name: '要比較的兩份 PDF' })).getAllByRole('listitem').map((item) => item.querySelector('[title], .compare-file__name')!.textContent);
const status = () => document.querySelector('.action-bar__status')!.textContent;

it('takes the file that was changed first as the old version, and compares right away', async () => {
  const { container } = render(<PdfCompare />);
  add(container, pdf('final3.pdf', 200), pdf('draft2.pdf', 100));
  const list = await screen.findByRole('list', { name: '不同的地方' });
  expect(slots()).toEqual(['draft2.pdf（2 頁）', 'final3.pdf（3 頁）']);
  expect(status()).toBe('2 處不同：修改 1、畫面 1');
  const [first, second] = within(list).getAllByRole('button');
  expect(first!.textContent).toBe('修改第 1 頁…為期三六個月…');
  expect(first!.getAttribute('aria-current')).toBe('true');
  fireEvent.click(second!);
  expect(second!.getAttribute('aria-current')).toBe('true');
  expect(screen.getByText('舊的版本，第 2 頁')).toBeTruthy();

  click('新舊對調');
  await waitFor(() => expect(slots()).toEqual(['final3.pdf（3 頁）', 'draft2.pdf（2 頁）']));
  await waitFor(() => expect(comparePdfs).toHaveBeenCalledTimes(2));
  expect(closed).toEqual([]);
});

it('waits for the second file, and a third one takes the place of the new version', async () => {
  const { container } = render(<PdfCompare />);
  add(container, pdf('one1.pdf'));
  await waitFor(() => expect(slots()).toEqual(['one1.pdf（1 頁）', '還沒選']));
  expect(screen.getByText('還差一份，選好就會開始比較')).toBeTruthy();
  expect(comparePdfs).not.toHaveBeenCalled();
  add(container, pdf('two2.pdf'));
  await screen.findByRole('list', { name: '不同的地方' });
  add(container, pdf('three3.pdf'));
  await waitFor(() => expect(slots()).toEqual(['one1.pdf（1 頁）', 'three3.pdf（3 頁）']));
  expect(closed).toEqual(['two2.pdf']);
  click('移除舊的版本');
  await waitFor(() => expect(slots()).toEqual(['還沒選', 'three3.pdf（3 頁）']));
  expect(screen.queryByRole('list', { name: '不同的地方' })).toBeNull();
});

it('exports only the pages with a difference unless told otherwise', async () => {
  const { container } = render(<PdfCompare />);
  add(container, pdf('old3.pdf', 1), pdf('new3.pdf', 2));
  await screen.findByRole('list', { name: '不同的地方' });
  click('下載對照 PDF');
  await waitFor(() => expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({ name: 'new3-compare.pdf' })));
  expect(requests[0]).toMatchObject({ type: 'compare', file: { name: 'old3.pdf' }, other: { name: 'new3.pdf' } });
  expect((requests[0] as unknown as { plan: PdfSideBySide }).plan.sheets).toHaveLength(2);
  expect(status()).toBe('已下載對照 PDF，共 2 頁');
  fireEvent.click(screen.getByRole('checkbox', { name: '對照 PDF 只放有不同的頁面' }));
  click('下載對照 PDF');
  await waitFor(() => expect(status()).toBe('已下載對照 PDF，共 3 頁'));
});

it('says so when the files are the same, and offers nothing to download', async () => {
  comparePdfs.mockResolvedValue({ ...FOUND, differences: [], places: [] });
  const { container } = render(<PdfCompare />);
  add(container, pdf('old3.pdf', 1), pdf('new3.pdf', 2));
  expect(await screen.findByText('兩份的文字、圖片與線條都一樣，沒有找到不同的地方。')).toBeTruthy();
  for (const name of ['下載對照 PDF', '複製清單', '接著處理']) expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
});

it('explains that a scanned file can only be compared by its looks', async () => {
  comparePdfs.mockResolvedValue({ ...FOUND, scanned: 'new' });
  const { container } = render(<PdfCompare />);
  add(container, pdf('old3.pdf', 1), pdf('new3.pdf', 2));
  expect(await screen.findByText(/^「new3\.pdf」沒有文字，可能是掃描的/)).toBeTruthy();
});

it('keeps the files it has when another one cannot be opened', async () => {
  const { container } = render(<PdfCompare />);
  add(container, pdf('one1.pdf'));
  await waitFor(() => expect(slots()).toHaveLength(2));
  add(container, pdf('locked.pdf'));
  expect((await screen.findByRole('alert')).textContent).toBe('locked.pdf：不支援加密 PDF');
  add(container, pdf('a1.pdf'), pdf('b1.pdf'), pdf('c1.pdf'));
  expect(screen.getByRole('alert').textContent).toBe('一次比較兩份，請只選兩個檔案');
  expect(slots()).toEqual(['one1.pdf（1 頁）', '還沒選']);
});

it('keeps the text differences when the rest is skipped', async () => {
  comparePdfs.mockImplementation((_old: unknown, _new: unknown, { onText, onProgress, signal }: Parameters<typeof import('../lib/pdf-compare-run')['comparePdfs']>[2]) => {
    onText({ ...FOUND, differences: [FOUND.differences[0]!], places: [0] });
    onProgress(40, 'look');
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error)));
  });
  const { container } = render(<PdfCompare />);
  add(container, pdf('old3.pdf', 1), pdf('new3.pdf', 2));
  await screen.findByRole('list', { name: '不同的地方' });
  click('不比圖片了');
  expect(status()).toBe('已停止，圖片與線條沒有比完');
  await waitFor(() => expect((screen.getByRole('button', { name: '下載對照 PDF' }) as HTMLButtonElement).disabled).toBe(false));
});
