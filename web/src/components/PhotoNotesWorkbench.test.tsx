// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { FEATURES } from '../lib/features';
import { toField } from '../lib/photo-notes';
import type { PhotoNotes } from '../lib/wasm-client';
import { ContinueWith } from './ContinueButton';
import PhotoNotesWorkbench from './PhotoNotesWorkbench';
import { CurrentEntry, entryFor } from './ToolPane';

const saved: File[] = [];
const zipped: Array<{ name: string; modified?: number }> = [];
vi.mock('../lib/save-file', () => ({ saveFile: (file: File) => saved.push(file) }));
vi.mock('../lib/wasm-url', () => ({ currentWasmUrl: () => 'test.wasm' }));
// 檔案內容是「格式|日期|dpi」；改好的檔案是要寫入的內容。
vi.mock('../lib/wasm-client', () => ({
  MediaWasmEngine: {
    load: async () => ({
      inspectImage: (bytes: Uint8Array) => {
        const [format, dateTime, dpi] = new TextDecoder().decode(bytes).split('|');
        return { format, dateTime: dateTime || null, dpi: dpi ? Number(dpi) : null, width: 3000, height: 2000 };
      },
      editPhoto: (bytes: Uint8Array, { moment, dpi }: PhotoNotes) => {
        if (new TextDecoder().decode(bytes).endsWith('!')) throw new Error('檔案可能已損壞，讀不出裡面的紀錄');
        return new TextEncoder().encode(moment ? toField(moment) : String(dpi));
      },
    }),
  },
}));
vi.mock('../lib/zip-blob', () => ({
  ZIP_MAX_BYTES: 0xffffffff,
  zipBlobs: async (files: Array<{ name: string; blob: Blob; modified?: number }>) => {
    zipped.push(...files.map(({ name, modified }) => ({ name, modified })));
    return new Blob([(await Promise.all(files.map(({ blob }) => blob.text()))).join('\n')]);
  },
}));

const next = vi.fn();
function open(title: string) {
  render(
    <ContinueWith value={next}>
      <CurrentEntry value={entryFor(FEATURES.find((feature) => feature.title === title)!)}><PhotoNotesWorkbench /></CurrentEntry>
    </ContinueWith>,
  );
}
beforeEach(() => {
  cleanup();
  saved.length = zipped.length = 0;
  next.mockClear();
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
});

const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const photo = (name: string, content: string) => new File([content], name, { lastModified: new Date(2020, 0, 2, 3, 4, 5).getTime() });
async function add(...files: File[]) {
  await act(async () => { fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } }); });
  await waitFor(() => expect(screen.queryByText('取消')).toBeNull());
}
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const rows = () => screen.getAllByRole('listitem').map((row) => row.textContent);
async function download(name: string | RegExp) {
  await act(async () => { fireEvent.click(button(name)); });
  await waitFor(() => expect(screen.queryByText('取消')).toBeNull());
  return saved.at(-1)!;
}

it('changes the date of one photo', async () => {
  open('修改照片拍攝日期');
  await add(photo('a.jpg', 'jpeg|2026:12:25 14:03:22'));
  expect((screen.getByLabelText('日期與時間') as HTMLInputElement).value).toContain('2026-12-25T14:03:22');
  expect(screen.queryByLabelText('a.jpg 的新日期')).toBeNull();
  change('日期與時間', '2001-02-03T04:05:06');
  const file = await download('下載');
  expect([file.name, await file.text(), file.lastModified]).toEqual(['a.jpg', '2001-02-03T04:05:06', new Date(2001, 1, 3, 4, 5, 6).getTime()]);
  change('日期與時間', '');
  expect(button('下載').disabled).toBe(true);
  expect(screen.getByText('還沒有新的日期')).toBeTruthy();
});

it('keeps many photos in order, and lets each have its own date', async () => {
  open('修改照片拍攝日期');
  await add(photo('b.jpg', 'jpeg'), photo('a.png', 'png'), photo('c.heic', 'heic'), photo('d.jpg', 'gif'));
  expect(screen.getByText('d.jpg：不能修改這種格式')).toBeTruthy();
  expect(screen.getByText('PNG 與 WebP 裡的日期，有些相簿不會讀。要最保險，請先轉成 JPEG 再改。')).toBeTruthy();
  expect(rows()[2]).toContain('這個 HEIC 檔裡沒有日期欄位，不能修改');
  change('日期與時間', '2001-02-03T04:05:06');
  expect(await (await download('下載 2 張（ZIP）')).text()).toBe('2001-02-03T04:05:06\n2001-02-03T04:05:07');
  expect(zipped).toEqual([{ name: 'a.png', modified: new Date(2001, 1, 3, 4, 5, 6).getTime() }, { name: 'b.jpg', modified: new Date(2001, 1, 3, 4, 5, 7).getTime() }]);
  change('b.jpg 的新日期', '1999-01-01T00:00:00');
  fireEvent.click(screen.getByRole('checkbox', { name: /每張晚 1 秒/ }));
  expect(await (await download('下載 2 張（ZIP）')).text()).toBe('2001-02-03T04:05:06\n1999-01-01T00:00:00');
  fireEvent.click(button('b.jpg 用回上面的日期'));
  expect(await (await download('下載 2 張（ZIP）')).text()).toBe('2001-02-03T04:05:06\n2001-02-03T04:05:06');
});

it('moves dates, and says which photos have none', async () => {
  open('修改照片拍攝日期');
  await add(photo('a.jpg', 'jpeg|2026:12:25 14:03:22'), photo('b.jpg', 'jpeg'));
  change('新的日期', 'shift');
  expect(screen.queryByText(/有 .* 張/)).toBeNull();
  change('方向', 'earlier');
  change('小時', '15');
  expect(rows()[0]).toContain('原本 2026/12/25 14:03 → 2026/12/24 23:03');
  expect(rows()[1]).toContain('原本沒有日期，不修改');
  expect(screen.getByText('有 1 張沒有拍攝日期，不會修改，也不會放進下載的檔案。')).toBeTruthy();
  expect(await (await download('下載')).text()).toBe('2026-12-24T23:03:22');
});

it('starts with the date in the name when the photo has none', async () => {
  open('修改照片拍攝日期');
  await add(photo('IMG_20240229_080509.jpg', 'jpeg'));
  expect((screen.getByLabelText('新的日期') as HTMLSelectElement).value).toBe('name');
  expect(await (await download('下載')).text()).toBe('2024-02-29T08:05:09');
  change('新的日期', 'file');
  expect(await (await download('下載')).text()).toBe('2020-01-02T03:04:05');
});

it('changes only the photos with another dpi, and shows the printed size', async () => {
  open('修改圖片 DPI');
  await add(photo('a.jpg', 'jpeg||72'), photo('b.jpg', 'jpeg||300'), photo('c.avif', 'avif'));
  expect(rows()).toEqual([expect.stringContaining('原本 72 dpi → 300 dpi，印出來 25.4 × 16.9 公分'), expect.stringContaining('原本 300 dpi，不用改'), expect.stringContaining('這個 AVIF 檔裡沒有 DPI 欄位，不能修改')]);
  expect(await (await download('下載')).text()).toBe('300');
  expect(saved[0]!.lastModified).toBe(new Date(2020, 0, 2, 3, 4, 5).getTime());
  change('DPI', 'custom');
  change('自訂 DPI', '350');
  expect(await (await download('下載 2 張（ZIP）')).text()).toBe('350\n350');
  expect(saved.at(-1)!.name).toBe('photos-350dpi.zip');
});

it('says why a photo cannot be changed and still gives the others', async () => {
  open('修改圖片 DPI');
  await add(photo('a.jpg', 'jpeg||72'), photo('b.jpg', 'jpeg||72|!'));
  expect(await (await download('下載 2 張（ZIP）')).text()).toBe('300');
  expect(saved[0]!.name).toBe('a.jpg');
  expect(screen.getByText('已下載 1 張，有 1 張改不了，沒有放進去')).toBeTruthy();
  expect(rows()[1]).toContain('檔案可能已損壞，讀不出裡面的紀錄');
  fireEvent.click(button('移除 a.jpg'));
  await act(async () => { fireEvent.click(button('下載')); });
  expect(screen.getByRole('alert').textContent).toContain('檔案可能已損壞');
  expect(saved).toHaveLength(1);
});
