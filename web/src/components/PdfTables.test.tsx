// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Letter, PageMarks } from '../lib/page-marks';
import { PdfTables } from './PdfTables';

const { openPdfPreview, buildXlsx } = vi.hoisted(() => ({ openPdfPreview: vi.fn(), buildXlsx: vi.fn() }));
vi.mock('../lib/pdf-preview', () => ({ openPdfPreview }));
vi.mock('../lib/xlsx', async (original) => ({ ...await original<typeof import('../lib/xlsx')>(), buildXlsx }));

const saved: Array<{ name: string; blob: Blob }> = [];
let content: PageMarks[] = [];
/** 每一列 20 點高，每一欄 100 點寬。 */
const page = (rows: string[][], left = 50): PageMarks => ({
  across: [], down: [], letters: rows.flatMap((row, at) => row.flatMap((text, column) => Array.from(text).map((letter, index): Letter => (
    { text: letter, x: left + column * 100 + index * 10, y: 100 + at * 20, width: 10, size: 10, angle: 0, starts: index === 0 }
  )))),
});
const first = [['日期', '摘要', '金額'], ['一', '電費', '1,200'], ['二', '水費', '300'], ['三', '房租', '9,000']];
const second = [['日期', '摘要', '金額'], ['四', '電話', '450'], ['五', '瓦斯', '600']];
const other = [['姓名', '分機'], ['王', '1234'], ['林', '5678'], ['陳', '9012']];

beforeEach(() => {
  saved.length = 0;
  content = [page(first), page(second), page(other, 200)];
  openPdfPreview.mockImplementation(async () => ({
    pageCount: content.length, signed: false, close: () => undefined, thumbnail: async () => null, size: async () => ({ width: 595, height: 842 }), marks: async (at: number) => content[at]!,
  }));
  buildXlsx.mockReset().mockResolvedValue(new Blob(['xlsx']));
  let blob: Blob;
  URL.createObjectURL = (made) => { blob = made as Blob; return 'blob:1'; };
  URL.revokeObjectURL = () => undefined;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { saved.push({ name: this.download, blob }); });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function openFile() {
  const { container } = render(<PdfTables />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], '對帳單.pdf')] } });
  await waitFor(() => expect(status()).toMatch(/個表格|沒有找到/));
}
const status = () => screen.getByRole('status').textContent;
const titles = () => screen.queryAllByRole('checkbox', { name: /^表格/ }).map((box) => box.closest('label')!.textContent);
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const sent = () => buildXlsx.mock.lastCall![0] as Array<{ name: string; rows: unknown[][] }>;

it('joins a table across pages and saves each table on its own sheet', async () => {
  await openFile();
  expect(titles()).toEqual(['表格 1 · 第 1–2 頁 · 6 列 3 欄', '表格 2 · 第 3 頁 · 4 列 2 欄']);
  expect(status()).toBe('已選 2 個表格，共 10 列');
  press('下載 Excel');
  await waitFor(() => expect(status()).toBe('已下載 2 個表格'));
  expect(saved[0]!.name).toBe('對帳單.xlsx');
  expect(sent().map(({ name, rows }) => [name, rows.length])).toEqual([['表格 1', 6], ['表格 2', 4]]);
  expect(sent()[0]!.rows[1]).toEqual(['一', '電費', { value: 1200, format: '#,##0' }]);
});

it('changes how the tables are saved without reading the file again', async () => {
  await openFile();
  fireEvent.click(screen.getByLabelText('把跨頁的表格接成一個，重複的標題只留一次'));
  expect(titles()).toHaveLength(3);
  fireEvent.click(screen.getByLabelText(/數字與日期可以加總/));
  fireEvent.click(screen.getByLabelText('所有表格放在同一張工作表'));
  press('下載 Excel');
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(sent()).toHaveLength(1);
  // 三個表格共 4 + 3 + 4 列，中間各空一列。
  expect(sent()[0]!.rows).toHaveLength(13);
  expect(sent()[0]!.rows[1]).toEqual(['一', '電費', '1,200']);
  expect(openPdfPreview).toHaveBeenCalledTimes(1);
});

it('saves only the chosen tables, as one CSV or several in a ZIP', async () => {
  await openFile();
  fireEvent.change(screen.getByLabelText('格式'), { target: { value: 'csv' } });
  press('下載 ZIP');
  await waitFor(() => expect(saved.map(({ name }) => name)).toEqual(['對帳單-csv.zip']));
  expect(new TextDecoder().decode(await saved[0]!.blob.arrayBuffer())).toContain('對帳單-2.csv');
  fireEvent.click(screen.getByRole('checkbox', { name: /^表格 1/ }));
  expect(status()).toBe('已選 1 個表格，共 4 列');
  press('下載 CSV');
  await waitFor(() => expect(saved).toHaveLength(2));
  expect(saved[1]!.name).toBe('對帳單.csv');
  expect(await saved[1]!.blob.text()).toBe('姓名,分機\r\n王,1234\r\n林,5678\r\n陳,9012\r\n');
  press('全選');
  press('取消全選');
  expect((screen.getByRole('button', { name: '下載 CSV' }) as HTMLButtonElement).disabled).toBe(true);
});

it('shows a few rows first and the rest when asked', async () => {
  content = [page([['編號', '名稱'], ...Array.from({ length: 9 }, (_, index) => [`甲${index}`, '螺絲'])])];
  await openFile();
  const rows = () => within(screen.getByRole('region', { name: '表格 1的內容' })).getAllByRole('row').length;
  expect(rows()).toBe(6);
  press('顯示全部 10 列');
  expect(rows()).toBe(10);
  press('收起來');
  expect(rows()).toBe(6);
});

it('explains when there is no table or no text at all', async () => {
  content = [page([['只有一句話']])];
  await openFile();
  expect(screen.getByText(/沒有找到表格。只要文字的話/)).toBeTruthy();
  cleanup();
  content = [page([])];
  await openFile();
  expect(screen.getByText(/可能是掃描或拍照做成的/)).toBeTruthy();
  expect((screen.getByRole('button', { name: '下載 Excel' }) as HTMLButtonElement).disabled).toBe(true);
});
