// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PdfRequest } from '../lib/pdf-limits';
import { PdfWorkbench } from './PdfWorkbench';
import { CurrentEntry } from './ToolPane';

const { convertSvg, openPdfPreview, readFirstPage, saveFile } = vi.hoisted(() => ({ convertSvg: vi.fn(), openPdfPreview: vi.fn(), readFirstPage: vi.fn(), saveFile: vi.fn() }));
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview, readFirstPage }));
vi.mock('../lib/save-file', () => ({ saveFile }));
vi.mock('../lib/svg-to-pdf', async (original) => ({ ...await original<object>(), convertSvg }));

const requests: PdfRequest[] = [];
const closed: string[] = [];

beforeEach(() => {
  requests.length = closed.length = 0;
  openPdfPreview.mockImplementation(async (file: File) => {
    if (file.name === 'locked.pdf') throw new Error('locked.pdf：不支援加密 PDF');
    return {
      pageCount: Number(/\d+/.exec(file.name)![0]),
      signed: false, hasForm: file.name.startsWith('form'),
      thumbnail: async (page: number) => `blob:${file.name}-${page}`,
      close: () => closed.push(file.name),
    };
  });
  readFirstPage.mockImplementation(async (file: File) => {
    if (file.name === 'locked.pdf') throw new Error('locked.pdf：不支援加密 PDF');
    return { pageCount: Number(/\d+/.exec(file.name)![0]), url: `blob:${file.name}`, signed: false, hasForm: file.name.startsWith('form') };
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
  for (const mock of [convertSvg, openPdfPreview, readFirstPage, saveFile]) mock.mockReset();
});

/** 畫面上看得到的選檔區；其他功能的藏起來了。 */
const picker = (container: HTMLElement) => [...container.querySelectorAll('input[type=file]')].find((each) => !each.parentElement!.closest('[hidden]'))!;
function add(container: HTMLElement, ...names: string[]) {
  const files = names.map((name) => new File(['x'], name, { type: 'application/pdf' }));
  fireEvent.change(picker(container), { target: { files } });
}

async function openPages(...names: string[]) {
  const { container } = render(<CurrentEntry value={{ mode: 'arrange' }}><PdfWorkbench wasmReady buildZip={async () => new ArrayBuffer(0)} /></CurrentEntry>);
  add(container, ...names);
  await screen.findByRole('list', { name: '輸出頁面' });
  return container;
}

const order = () => screen.getAllByRole('img').map((image) => image.getAttribute('src')!.replace('blob:', ''));
async function download() {
  click('下載 PDF');
  await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/^完成/));
}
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
  await download();
  const request = requests[0];
  expect(request.type === 'arrange' && [request.files.map(({ name }) => name), request.pages]).toEqual([
    ['two2.pdf', 'one1.pdf'],
    [{ file: 0, page: 1, turn: 90 }, { file: 1, page: 0, turn: 0 }],
  ]);
  expect(saveFile.mock.calls[0]![0].name).toBe('two2-arranged.pdf');
});

it('adds a blank page after any page', async () => {
  await openPages('two2.pdf');
  click('在第 1 頁後面加一張空白頁');
  expect(screen.getByRole('status').textContent).toBe('已在第 1 頁後面加一張空白頁');
  expect(screen.getByRole('button', { name: '刪除第 3 頁' })).toBeTruthy();
  await download();
  const [request] = requests;
  expect(request.type === 'arrange' && request.pages).toEqual([{ file: 0, page: 0, turn: 0 }, { file: 0, page: 0, turn: 0, blank: true }, { file: 0, page: 1, turn: 0 }]);
});

it('merges PDFs and pictures in the order shown, with the chosen pages', async () => {
  const { container } = render(<PdfWorkbench wasmReady buildZip={async () => new ArrayBuffer(0)} />);
  add(container, 'three3.pdf');
  await screen.findByRole('list', { name: 'PDF 順序' });
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
  const photo = new File(['x'], 'photo.jpg', { type: 'image/jpeg' });
  fireEvent.change(picker(container), { target: { files: [photo] } });
  await screen.findByRole('list', { name: '檔案順序' });
  expect(screen.getByRole('status').textContent).toBe('2 個檔案，共 4 頁');

  const pages = screen.getByRole('textbox', { name: '第 1 個要留下的頁碼，留白就是全部' });
  fireEvent.change(pages, { target: { value: '9' } });
  expect(screen.getByRole('alert').textContent).toBe('第 1 個：頁碼必須在 1–3 之間，而且要由小到大');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '下載 PDF' }).disabled).toBe(true);
  fireEvent.change(pages, { target: { value: '1-2' } });
  fireEvent.change(screen.getByRole('combobox', { name: '圖片的頁面' }), { target: { value: 'original' } });
  fireEvent.click(screen.getByRole('checkbox', { name: /雙面列印/ }));
  click('把第 2 個往前移');
  await download();
  expect(requests[0]).toMatchObject({ type: 'merge', even: true, size: 'original', inputs: [{ file: photo, picture: true }, { range: '1-2' }] });
  expect(saveFile.mock.calls[0]![0].name).toBe('photo-merged.pdf');
});

it('adds the files it can read and says what is wrong with the others', async () => {
  const { container } = render(<PdfWorkbench wasmReady buildZip={async () => new ArrayBuffer(0)} />);
  add(container, 'locked.pdf', 'one1.pdf');
  expect((await screen.findByRole('alert')).textContent).toBe('locked.pdf：不支援加密 PDF');
  await waitFor(() => expect(order()).toEqual(['one1.pdf']));
  await download();
  expect(saveFile.mock.calls[0]![0].name).toBe('one1-pages.pdf');
});

const svgFile = (name: string) => new File(['<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>'], name, { type: 'image/svg+xml' });
const convertTo = (...missing: string[]) => convertSvg.mockImplementation(async (file: File) => ({ file: new File(['%PDF'], file.name.replace('.svg', '.pdf')), missing: new Set(missing) }));

it('turns SVGs into one PDF or one each, and says what became a picture', async () => {
  convertTo('picture', '動畫');
  const { container } = render(<CurrentEntry value={{ mode: 'svg' }}><PdfWorkbench wasmReady buildZip={async () => new ArrayBuffer(0)} /></CurrentEntry>);
  fireEvent.change(picker(container), { target: { files: [svgFile('logo.svg')] } });
  await screen.findByRole('list', { name: '檔案順序' });
  expect(screen.queryByRole('combobox', { name: '存成' })).toBeNull();
  await download();
  expect(convertSvg.mock.calls[0]![1]).toMatchObject({ paper: 'original' });
  expect(requests).toHaveLength(0);
  expect(saveFile.mock.calls[0]!.map(({ name }: File) => name)).toEqual(['logo.pdf']);
  expect(screen.getByText('陰影、模糊這類特效 PDF 沒有，那幾個地方改成 300 DPI 的圖片。這些沒有轉進去：動畫。')).toBeTruthy();

  fireEvent.change(picker(container), { target: { files: [svgFile('chart.svg')] } });
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('2 個 SVG'));
  expect(screen.queryByText(/300 DPI/)).toBeNull();
  await download();
  expect(requests[0]).toMatchObject({ type: 'merge', inputs: [{ file: { name: 'logo.pdf' }, drawing: true }, { file: { name: 'chart.pdf' }, drawing: true }] });
  expect(saveFile.mock.calls[1]![0].name).toBe('logo-merged.pdf');

  fireEvent.change(screen.getByRole('combobox', { name: '存成' }), { target: { value: 'apart' } });
  click('下載 ZIP');
  await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/^完成，共 2 份/));
  expect(saveFile.mock.calls[2]![0].name).toBe('svg-pdf.zip');
});

it('mixes SVGs with PDFs and pictures', async () => {
  convertTo();
  const { container } = render(<PdfWorkbench wasmReady buildZip={async () => new ArrayBuffer(0)} />);
  add(container, 'two2.pdf');
  await screen.findByRole('list', { name: 'PDF 順序' });
  fireEvent.change(picker(container), { target: { files: [svgFile('logo.svg')] } });
  await screen.findByRole('list', { name: '檔案順序' });
  await download();
  expect(convertSvg.mock.calls[0]![1]).toMatchObject({ paper: 'a4' });
  expect(requests[0]).toMatchObject({ inputs: [{ file: { name: 'two2.pdf' } }, { file: { name: 'logo.pdf' }, drawing: true }] });
});

it('turns pictures into a PDF named after the first one', async () => {
  const { container } = render(<CurrentEntry value={{ mode: 'images' }}><PdfWorkbench wasmReady buildZip={async () => new ArrayBuffer(0)} /></CurrentEntry>);
  fireEvent.change(picker(container), { target: { files: [new File(['x'], 'photo.webp', { type: 'image/webp' })] } });
  await screen.findByText('已加入 1 張圖片');
  await download();
  expect(requests[0]).toMatchObject({ type: 'merge', size: 'a4', inputs: [{ picture: true }] });
  expect(saveFile.mock.calls[0]![0].name).toBe('photo.pdf');
});

it('undoes each step, even after the last page is gone', async () => {
  await openPages('one1.pdf');
  click('第 1 頁向右轉 90 度');
  click('刪除第 1 頁');
  expect(screen.queryByRole('list', { name: '輸出頁面' })).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '下載 PDF' }).disabled).toBe(true);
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

it('says that a filled form becomes part of the page, as long as one of its pages is there', async () => {
  await openPages('form1.pdf', 'b2.pdf');
  expect(screen.getByText(/^form1.pdf 有可以填寫的欄位/)).toBeTruthy();
  click('刪除第 1 頁');
  expect(screen.queryByText(/有可以填寫的欄位/)).toBeNull();
});
