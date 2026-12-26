// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FEATURES } from '../lib/features';
import SubtitleWorkbench from './SubtitleWorkbench';
import { entryFor, ToolPane } from './ToolPane';

const readVideoSubtitles = vi.hoisted(() => vi.fn());
vi.mock('../lib/video-subtitles', async (original) => ({ ...await original<object>(), readVideoSubtitles }));
const saved: File[] = [];
vi.mock('../lib/save-file', () => ({ saveFile: (file: File) => saved.push(file) }));

const srt = (...starts: number[]) => starts.map((at, index) => `${index + 1}\n00:00:${String(at).padStart(2, '0')},000 --> 00:00:${String(at + 1).padStart(2, '0')},500\n第 ${at} 秒\n`).join('\n');
const fileOf = (name: string, ...parts: BlobPart[]) => new File(parts, name);

beforeEach(() => { saved.length = 0; });
afterEach(cleanup);

function start(slug?: string) {
  const feature = FEATURES.find((each) => each.slug === slug);
  render(<ToolPane active entry={feature && entryFor(feature)}><SubtitleWorkbench /></ToolPane>);
}
async function add(...files: File[]) {
  await act(async () => { fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } }); });
}
const text = () => (screen.getByLabelText(/^做好的內容/) as HTMLTextAreaElement).value;
const pick = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const isOpen = (title: string) => screen.getByText(title, { selector: 'summary strong' }).closest('details')!.open;

it('converts to the format people usually want, and keeps the file name', async () => {
  start('convert-subtitles');
  expect(screen.queryByText('存成')).toBeNull();
  await add(fileOf('第一集.vtt', 'WEBVTT\n\n00:01.000 --> 00:02.000 line:0\n<i>嗨</i>\n'));
  expect(isOpen('存成')).toBe(true);
  expect(text()).toBe('1\n00:00:01,000 --> 00:00:02,000\n<i>嗨</i>\n');
  fireEvent.click(button('下載 SRT'));
  expect(saved.map(({ name, type }) => [name, type])).toEqual([['第一集.srt', 'application/x-subrip']]);
  pick('格式', 'txt');
  expect(text()).toBe('嗨\n');
  fireEvent.click(screen.getByLabelText('每句前面加上開始時間'));
  expect(text()).toBe('[00:00:01] 嗨\n');
  expect(button('下載 TXT').disabled).toBe(false);
});

it('offers VTT when the file is already SRT', async () => {
  start('convert-subtitles');
  await add(fileOf('a.srt', srt(1)));
  expect(text()).toMatch(/^WEBVTT/);
});

it('moves every sentence, or only those after a chosen one', async () => {
  start('shift-subtitles');
  await add(fileOf('a.srt', srt(1, 5, 9)));
  expect(isOpen('調整時間')).toBe(true);
  expect(text()).toContain('00:00:01,000 --> 00:00:02,500');
  pick('移動幾秒', '2.5');
  expect(text()).toContain('00:00:03,500 --> 00:00:05,000');
  pick('方向', 'earlier');
  expect(text()).toMatch(/^1\n00:00:02,500 --> 00:00:04,000\n第 5 秒/);
  expect(screen.getByText('有 1 句移到開頭以前，不會留下來。')).toBeTruthy();
  pick('從哪一句開始', '2');
  expect(text().match(/\d\d,\d+ -->/g)).toEqual(['01,000 -->', '05,000 -->', '06,500 -->']);
  expect(button('下載 SRT').disabled).toBe(false);
});

it('fits two sentences to the times people type', async () => {
  start('shift-subtitles');
  await add(fileOf('a.srt', srt(10, 20, 30)));
  pick('怎麼調整', 'stretch');
  const [first, last] = screen.getAllByLabelText('應該在這個時間出現') as HTMLInputElement[];
  expect([first!.value, last!.value]).toEqual(['00:00:10.000', '00:00:30.000']);
  fireEvent.change(last!, { target: { value: '0:40' } });
  fireEvent.blur(last!);
  expect(last!.value).toBe('00:00:40.000');
  expect(text().match(/\d\d,\d+ -->/g)).toEqual(['10,000 -->', '25,000 -->', '40,000 -->']);
  fireEvent.change(last!, { target: { value: '0:05' } });
  expect(screen.getByRole('alert').textContent).toBe('兩句的先後順序要和原本一樣');
  expect(button('下載 SRT').disabled).toBe(true);
  pick('接近結尾的一句', '0');
  expect(screen.getByRole('alert').textContent).toBe('請選時間不同的兩句');
});

it('reads old encodings, and lets people choose another one', async () => {
  const big5 = Uint8Array.from([0xa7, 0x41, 0xad, 0xcc, 0xa6, 0x6e]);
  start('fix-garbled-subtitles');
  await add(fileOf('舊.srt', '1\n00:00:01,000 --> 00:00:02,000\n', big5, '\n'));
  expect(isOpen('文字編碼')).toBe(true);
  expect(text()).toContain('你們好');
  pick('原本的編碼', 'shift_jis');
  expect(text()).not.toContain('你們好');
  pick('原本的編碼', 'utf-16le');
  expect(screen.getByRole('alert').textContent).toContain('讀不出內容');
  pick('原本的編碼', '');
  expect(text()).toContain('你們好');
  fireEvent.click(button('下載 SRT'));
  fireEvent.click(screen.getByLabelText(/在檔案開頭註明是 UTF-8/));
  fireEvent.click(button('下載 SRT'));
  const starts = await Promise.all(saved.map(async (file) => [...new Uint8Array(await file.arrayBuffer())].slice(0, 3)));
  expect(starts).toEqual([[0x31, 0x0d, 0x0a], [0xef, 0xbb, 0xbf]]);
});

it('starts over after clearing, without the encoding chosen for the last file', async () => {
  start('fix-garbled-subtitles');
  await add(fileOf('a.srt', srt(1)));
  expect(screen.getByText('1 句 · SRT · UTF-8')).toBeTruthy();
  pick('原本的編碼', 'shift_jis');
  expect(text()).not.toContain('第 1 秒');
  fireEvent.click(button('清空'));
  expect(screen.queryByLabelText('做好的內容')).toBeNull();
  await add(fileOf('b.srt', srt(2)));
  expect(text()).toContain('第 2 秒');
});

it('handles many files at once and saves them in one ZIP', async () => {
  start('convert-subtitles');
  await add(fileOf('第10集.srt', srt(1)), fileOf('第2集.srt', srt(1, 2)), fileOf('壞.srt', '沒有時間'));
  expect(screen.getByRole('alert').textContent).toContain('壞.srt：找不到時間');
  expect(screen.getAllByRole('button', { pressed: true }).map((each) => each.textContent)).toEqual([expect.stringContaining('第2集.srt')]);
  fireEvent.click(screen.getByText('第10集.srt'));
  expect(screen.getByLabelText('做好的內容：第10集.srt')).toBeTruthy();
  pick('移動幾秒', '1');
  expect(screen.queryByLabelText('怎麼調整')).toBeNull();
  expect(text()).toContain('00:00:02.000 -->');
  fireEvent.click(button('下載 ZIP'));
  await waitFor(() => expect(saved.map(({ name }) => name)).toEqual(['subtitles.zip']));
  const zip = new TextDecoder().decode(await saved[0]!.arrayBuffer());
  expect(zip).toContain('第2集.vtt');
  expect(zip).toContain('第10集.vtt');
  fireEvent.click(button('移除 第10集.srt'));
  expect(button('下載 VTT')).toBeTruthy();
});

it('says when there is nothing to read', async () => {
  start();
  await add(fileOf('筆記.txt', '今天天氣很好'));
  expect(screen.getByRole('alert').textContent).toContain('找不到時間');
  expect(screen.queryByRole('button', { name: /^下載/ })).toBeNull();
});

const track = (language: string, title: string, ...lines: string[]) => ({
  format: 'srt', language, title, forced: false, described: false, head: new Uint8Array(),
  cues: lines.map((line, at) => ({ startSec: at, endSec: at + 1, text: new TextEncoder().encode(line) })),
});

it('lists every track of a video and saves one or all of them', async () => {
  start('extract-subtitles');
  expect(screen.getByRole('button', { name: '選取影片' })).toBeTruthy();
  readVideoSubtitles.mockResolvedValueOnce({ tracks: [track('chi', '', '嗨'), track('eng', '導演評論', 'Hi', 'Bye')], pictures: 1, unknown: 0, broken: false });
  await add(fileOf('電影.mkv', 'x'));
  expect(screen.getByText('中文 · 1 句 · SRT · UTF-8')).toBeTruthy();
  expect(screen.getByText('英文 · 導演評論 · 2 句 · SRT · UTF-8')).toBeTruthy();
  expect(screen.getByText('電影.mkv：另外 1 份字幕是圖片，不能轉成文字。')).toBeTruthy();
  expect(text()).toContain('嗨');
  fireEvent.click(screen.getByText('電影.en.srt'));
  expect(text()).toContain('Hi');
  fireEvent.click(button('只下載這份'));
  expect(saved.map(({ name }) => name)).toEqual(['電影.en.srt']);
  pick('格式', 'txt');
  fireEvent.click(button('下載 ZIP'));
  await waitFor(() => expect(saved.at(-1)!.name).toBe('subtitles.zip'));
});

it('says why nothing came out, and can stop looking', async () => {
  start('extract-subtitles');
  const nothing = { tracks: [], pictures: 0, unknown: 0, broken: false };
  readVideoSubtitles.mockResolvedValueOnce(nothing).mockResolvedValueOnce({ ...nothing, pictures: 2 });
  await add(fileOf('a.mp4', 'x'), fileOf('b.mkv', 'x'));
  expect(screen.getByRole('alert').textContent).toBe('a.mp4：裡面沒有字幕。看得到字幕的話，是直接印在畫面上，取不出來\nb.mkv：裡面的字幕是圖片（藍光或 DVD），不能轉成文字');
  readVideoSubtitles.mockImplementationOnce((_file, { signal, onProgress }) => new Promise((_, reject) => {
    onProgress(40);
    signal.addEventListener('abort', () => reject(signal.reason));
  }));
  await add(fileOf('c.srt', srt(1)), fileOf('d.srt', srt(1)));
  await add(fileOf('long.mkv', 'x'));
  // 讀影片的時候不能改清單，不然讀完會用舊的清單蓋回來。
  expect([button('清空').disabled, button('移除 c.srt').disabled]).toEqual([true, true]);
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('40');
  await act(async () => { fireEvent.click(button('取消')); });
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(button('清空').disabled).toBe(false);
});
