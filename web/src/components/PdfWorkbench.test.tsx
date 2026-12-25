// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PdfRequest } from '../lib/pdf-limits';
import { PdfWorkbench } from './PdfWorkbench';
import { CurrentEntry } from './ToolPane';

const openPdfPreview = vi.hoisted(() => vi.fn());
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));

const requests: PdfRequest[] = [];
const closed: string[] = [];

beforeEach(() => {
  requests.length = closed.length = 0;
  openPdfPreview.mockImplementation(async (file: File) => {
    if (file.name === 'locked.pdf') throw new Error('locked.pdf：不支援加密 PDF');
    return {
      pageCount: Number(/\d+/.exec(file.name)![0]),
      thumbnail: async (page: number) => `blob:${file.name}-${page}`,
      close: () => closed.push(file.name),
    };
  });
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: unknown }) => void;
    postMessage(request: PdfRequest) {
      requests.push(request);
      queueMicrotask(() => this.onmessage?.({ data: { ok: true, buffer: new ArrayBuffer(1), pageCount: 2 } }));
    }
    terminate() {}
  });
  URL.createObjectURL = () => 'blob:result';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  openPdfPreview.mockReset();
});

function add(container: HTMLElement, ...names: string[]) {
  const files = names.map((name) => new File(['x'], name, { type: 'application/pdf' }));
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files } });
}

async function openPages(...names: string[]) {
  const { container } = render(<CurrentEntry value={{ mode: 'arrange' }}><PdfWorkbench wasmReady buildZip={async () => new ArrayBuffer(0)} /></CurrentEntry>);
  add(container, ...names);
  await screen.findByRole('list', { name: '輸出頁面' });
  return container;
}

const order = () => screen.getAllByRole('img').map((image) => image.getAttribute('src')!.replace('blob:', ''));
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

it('turns, moves, and deletes pages from several files, then exports exactly that', async () => {
  await openPages('two2.pdf', 'one1.pdf');
  await waitFor(() => expect(order()).toEqual(['two2.pdf-0', 'two2.pdf-1', 'one1.pdf-0']));

  click('把第 3 頁往前移');
  expect(order()).toEqual(['two2.pdf-0', 'one1.pdf-0', 'two2.pdf-1']);
  expect(document.activeElement?.getAttribute('aria-label')).toBe('把第 2 頁往前移');
  const position = screen.getByRole('textbox', { name: '第 3 頁要移到第幾頁' });
  fireEvent.change(position, { target: { value: '1' } });
  // 還沒確認前卡片不動，才能輸入兩位數。
  expect(order()[0]).toBe('two2.pdf-0');
  fireEvent.keyDown(position, { key: 'Enter' });
  expect(order()).toEqual(['two2.pdf-1', 'two2.pdf-0', 'one1.pdf-0']);
  expect(screen.getByRole('status').textContent).toBe('已移到第 1 頁');

  click('第 1 頁向右轉 90 度');
  click('刪除第 2 頁');
  expect(order()).toEqual(['two2.pdf-1', 'one1.pdf-0']);
  click('產生 PDF');
  await screen.findByRole('link', { name: '下載 PDF' });
  const request = requests[0];
  expect(request.type === 'arrange' && [request.files.map(({ name }) => name), request.pages]).toEqual([
    ['two2.pdf', 'one1.pdf'],
    [{ file: 0, page: 1, turn: 90 }, { file: 1, page: 0, turn: 0 }],
  ]);
  // 再改就要重新產生。
  click('全部旋轉');
  expect(screen.queryByRole('link', { name: '下載 PDF' })).toBeNull();
});

it('adds a blank page after any page', async () => {
  await openPages('two2.pdf');
  click('在第 1 頁後面加一張空白頁');
  expect(screen.getByRole('status').textContent).toBe('已在第 1 頁後面加一張空白頁');
  expect(screen.getByRole('button', { name: '刪除第 3 頁' })).toBeTruthy();
  click('產生 PDF');
  await screen.findByRole('link', { name: '下載 PDF' });
  const [request] = requests;
  expect(request.type === 'arrange' && request.pages).toEqual([{ file: 0, page: 0, turn: 0 }, { file: 0, page: 0, turn: 0, blank: true }, { file: 0, page: 1, turn: 0 }]);
});

it('can start every merged file on the front side', async () => {
  const { container } = render(<PdfWorkbench wasmReady buildZip={async () => new ArrayBuffer(0)} />);
  add(container, 'one1.pdf');
  await screen.findByText('one1.pdf');
  expect(screen.queryByRole('checkbox')).toBeNull();
  add(container, 'two2.pdf');
  fireEvent.click(await screen.findByRole('checkbox', { name: /雙面列印/ }));
  click('產生 PDF');
  await screen.findByRole('link', { name: '下載 PDF' });
  expect(requests[0]).toMatchObject({ type: 'pages', even: true });
});

it('undoes each step, even after the last page is gone', async () => {
  await openPages('one1.pdf');
  click('第 1 頁向右轉 90 度');
  click('刪除第 1 頁');
  expect(screen.queryByRole('list', { name: '輸出頁面' })).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '產生 PDF' }).disabled).toBe(true);
  click('復原');
  expect(screen.getByText('轉 90°')).toBeTruthy();
  click('復原');
  expect(screen.queryByText('轉 90°')).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '復原' }).disabled).toBe(true);
});

it('keeps the current pages when a new file cannot be added', async () => {
  const container = await openPages('one1.pdf');
  add(container, 'three3.pdf', 'locked.pdf');
  expect((await screen.findByRole('alert')).textContent).toBe('locked.pdf：不支援加密 PDF');
  await waitFor(() => expect(order()).toEqual(['one1.pdf-0']));
  expect(closed).toEqual(['three3.pdf']);
  add(container, 'many400.pdf');
  await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/最多 400 頁/));
  expect(closed).toEqual(['three3.pdf', 'many400.pdf']);
});
