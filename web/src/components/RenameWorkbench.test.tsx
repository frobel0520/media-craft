// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { FEATURES } from '../lib/features';
import type { FileMoment } from '../lib/file-moment';
import { ContinueWith } from './ContinueButton';
import RenameWorkbench from './RenameWorkbench';
import { CurrentEntry, entryFor } from './ToolPane';

const saved: File[] = [];
const handed: File[] = [];
const zipped: Array<{ name: string; modified?: number }> = [];
let hold: Promise<void> | null = null;
vi.mock('../lib/save-file', () => ({ saveFile: (file: File) => saved.push(file) }));
vi.mock('../lib/wasm-url', () => ({ currentWasmUrl: () => 'test.wasm' }));
vi.mock('../lib/wasm-client', () => ({ MediaWasmEngine: { load: async () => ({ inspectImage: () => ({ dateTime: null }) }) } }));
vi.mock('../lib/file-moment', async (original) => ({
  ...(await original<typeof import('../lib/file-moment')>()),
  // 檔案內容是日期；「?」代表只有修改時間。
  readMoment: async (file: File): Promise<FileMoment> => {
    await hold;
    const text = await file.text();
    return text === '?' ? { date: new Date(2020, 0, 1), from: 'file' } : { date: new Date(2026, 11, Number(text), 14, 3, 22), from: 'taken' };
  },
}));
vi.mock('../lib/zip-blob', () => ({
  ZIP_MAX_BYTES: 0xffffffff,
  zipBlobs: async (files: typeof zipped) => {
    zipped.push(...files.map(({ name, modified }) => ({ name, modified })));
    return new Blob(['zip']);
  },
}));

let rerender: (page: ReactElement) => void;
const page = (title: string) => (
  <ContinueWith value={(...files) => { handed.push(...files); }}>
    <CurrentEntry value={entryFor(FEATURES.find((feature) => feature.title === title)!)}><RenameWorkbench /></CurrentEntry>
  </ContinueWith>
);

beforeEach(() => {
  saved.length = handed.length = zipped.length = 0;
  hold = null;
  ({ rerender } = render(page('照片依拍攝日期改名')));
});
afterEach(cleanup);

async function add(...files: Array<[name: string, content: string]>) {
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: files.map(([name, content]) => new File([content], name, { lastModified: 5000 })) } });
  await screen.findByRole('button', { name: `移除 ${files.at(-1)![0]}` });
}
const names = () => [...document.querySelectorAll('.rename-list strong')].map((element) => element.textContent);
const pattern = () => screen.getByLabelText<HTMLInputElement>('新檔名', { selector: 'input' });
const type = (value: string) => fireEvent.change(pattern(), { target: { value } });

it('shows the new names right away and downloads them in one archive', async () => {
  await add(['b.JPG', '26'], ['a.jpg', '25']);
  expect(names()).toEqual(['20261225_01.jpg', '20261226_02.jpg']);
  expect(screen.getAllByText('拍攝時間 2026/12/25 14:03')).toHaveLength(1);
  fireEvent.change(screen.getByLabelText('編號順序'), { target: { value: 'newest' } });
  expect(names()).toEqual(['20261226_01.jpg', '20261225_02.jpg']);
  fireEvent.click(screen.getByRole('button', { name: '下載 2 個檔案（ZIP）' }));
  await screen.findByText('已下載 2 個檔案');
  expect(zipped).toEqual([{ name: '20261226_01.jpg', modified: 5000 }, { name: '20261225_02.jpg', modified: 5000 }]);
  expect(saved.map(({ name }) => name)).toEqual(['renamed.zip']);
});

it('puts a code where the cursor is', async () => {
  await add(['a.jpg', '25']);
  type('京都__完');
  pattern().setSelectionRange(3, 3);
  fireEvent.click(screen.getByRole('button', { name: '放入時間' }));
  expect(pattern().value).toBe('京都_{時間}_完');
  expect(names()).toEqual(['京都_140322_完.jpg']);
  await waitFor(() => expect(pattern().selectionStart).toBe(7));
  // 緊接在另一個代號後面時，中間加底線。
  fireEvent.click(screen.getByRole('button', { name: '放入編號' }));
  expect(pattern().value).toBe('京都_{時間}_{編號}_完');
});

it('saves a single file as it is and passes files on', async () => {
  await add(['a.jpg', '25']);
  type('海邊');
  fireEvent.click(screen.getByRole('button', { name: '下載' }));
  expect([saved[0]!.name, await saved[0]!.text(), saved[0]!.lastModified]).toEqual(['海邊.jpg', '25', 5000]);
  fireEvent.click(screen.getByRole('button', { name: '接著處理' }));
  expect(handed.map(({ name }) => name)).toEqual(['海邊.jpg']);
});

it('explains names that clash and dates that may be wrong', async () => {
  await add(['a.jpg', '25'], ['b.jpg', '?']);
  expect(screen.getByText(/有 1 個檔案沒有拍攝時間/)).toBeTruthy();
  type('合照');
  expect(names()).toEqual(['合照.jpg', '合照 (2).jpg']);
  expect(screen.getByText(/有 1 個檔案會同名/)).toBeTruthy();
  expect(screen.queryByText(/沒有拍攝時間/)).toBeNull();
  type(' ');
  expect(screen.getByRole('alert').textContent).toBe('請輸入新檔名的格式');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '下載 2 個檔案（ZIP）' }).disabled).toBe(true);
});

it('can stop reading and does not offer a download when nothing changes', async () => {
  await add(['a.jpg', '25']);
  type('{原檔名}');
  expect(screen.getByText('名稱都和原本一樣')).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '下載' }).disabled).toBe(true);
  let release = () => {};
  hold = new Promise((resolve) => { release = resolve; });
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['1'], 'x.jpg'), new File(['2'], 'y.jpg')] } });
  fireEvent.click(await screen.findByRole('button', { name: '取消' }));
  release();
  await screen.findByText('已取消');
  expect(names()).toEqual(['a.jpg']);
});

it('keeps the old name and adds a number when the feature is not about dates', async () => {
  rerender(page('批次改檔名'));
  await add(['b.JPG', '26'], ['a.jpg', '25']);
  expect(names()).toEqual(['a_01.jpg', 'b_02.jpg']);
});
