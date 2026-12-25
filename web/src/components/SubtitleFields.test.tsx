// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Subtitles } from '../lib/subtitles';
import { GIF_TIMELINE } from './ClipRangeFields';
import { SubtitleFields, useSubtitles } from './SubtitleFields';

afterEach(cleanup);

const video = { currentTime: 0, pause: vi.fn() };
let latest: Subtitles | null = null;

function Harness({ timeline }: { timeline?: typeof GIF_TIMELINE }) {
  const videoSubtitles = useSubtitles(timeline);
  const player = useRef(video as unknown as HTMLVideoElement);
  latest = videoSubtitles.subtitles;
  return <SubtitleFields videoSubtitles={videoSubtitles} player={player} durationSec={10} kept={[{ startSec: 0, endSec: 6 }]} baseName="clip" disabled={false} />;
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const text = () => screen.getByLabelText<HTMLTextAreaElement>(/句的文字$/);
const write = (value: string) => fireEvent.change(text(), { target: { value } });
const addAt = (sec: number, value: string) => {
  video.currentTime = sec;
  click('在目前畫面加一句');
  write(value);
};
const times = () => latest?.cues.map(({ startSec, endSec, text: words }) => [startSec, endSec, words]);
const open = (timeline?: typeof GIF_TIMELINE) => {
  video.currentTime = 0;
  render(<Harness timeline={timeline} />);
};
const paste = (value: string) => {
  click('貼上字幕');
  fireEvent.change(screen.getByLabelText('SRT 或 VTT 的內容'), { target: { value } });
  click(/^(加入字幕|取代目前的字幕)$/);
};

it('adds sentences while watching, ending the one before', () => {
  open();
  addAt(1, '第一句');
  expect(video.pause).toHaveBeenCalled();
  addAt(2.5, '第二句');
  expect(times()).toEqual([[1, 2.5, '第一句'], [2.5, 5.5, '第二句']]);
  video.currentTime = 4;
  click('到目前畫面消失');
  expect(times()![1]).toEqual([2.5, 4, '第二句']);

  // 同一個時間再按一次：接在後面，不會疊在一起。
  addAt(1, '插隊');
  expect(times()).toEqual([[1, 2.5, '第一句'], [2.5, 4, '第二句'], [4, 7, '插隊']]);
  click('復原');
  click('復原');
  expect(times()).toHaveLength(2);
});

it('shares the time when the sentence before already runs to the end', () => {
  open();
  addAt(8, '最後');
  addAt(8, '再一句');
  expect(times()).toEqual([[8, 9, '最後'], [9, 10, '再一句']]);
});

it('gives sentences on a GIF less time, and names the GIF', () => {
  open(GIF_TIMELINE);
  expect(screen.getByText(/字幕會直接畫在 GIF 上/)).toBeTruthy();
  addAt(1, '早安');
  expect(times()).toEqual([[1, 2, '早安']]);
  expect(screen.getByRole('button', { name: /早安$/ }).textContent).toBe('1.00 秒早安');
  video.currentTime = 1.05;
  click('到目前畫面消失');
  expect(times()).toEqual([[1, 1.05, '早安']]);
  paste('00:00:07,000 --> 00:00:08,000\n剪掉了');
  expect(screen.getByText('字幕的時間都已經在「剪頭尾」剪掉，不會出現。')).toBeTruthy();
});

it('undoes a whole sentence of typing at once', () => {
  open();
  addAt(1, '一');
  write('一二');
  write('一二三');
  click('復原');
  expect(text().value).toBe('');
  click('重做');
  expect(text().value).toBe('一二三');
});

it('does not keep a sentence nobody wrote', () => {
  open();
  video.currentTime = 1;
  click('在目前畫面加一句');
  expect(latest).toBeNull();
  addAt(3, '有字');
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  expect(times()).toEqual([[3, 6, '有字']]);
});

it('reads pasted subtitles, moves them all, and removes one', () => {
  open();
  paste('沒有時間的文字');
  expect(screen.getByRole('alert').textContent).toContain('找不到時間');
  click('貼上字幕');
  paste('1\n00:00:01,000 --> 00:00:02,000\n甲\n\n2\n00:00:03,000 --> 00:00:04,000\n乙\n\n3\n00:00:05,000 --> 00:00:04,000\n反了');
  expect(screen.getByRole('status').textContent).toBe('已加入 2 句，另外 1 句沒有文字或時間不對，沒有加入。');
  expect(screen.queryByLabelText('SRT 或 VTT 的內容')).toBeNull();

  click('全部延後');
  click('全部延後');
  expect(times()).toEqual([[2, 3, '甲'], [4, 5, '乙']]);
  click('復原');
  expect(times()).toEqual([[1, 2, '甲'], [3, 4, '乙']]);

  click(/乙$/);
  expect(video.currentTime).toBe(3);
  click('移除這一句');
  expect(times()).toEqual([[1, 2, '甲']]);
  expect(text().value).toBe('甲');
});

it('says when sentences will not be seen', () => {
  open();
  paste('00:00:07,000 --> 00:00:08,000\n剪掉了');
  expect(screen.getByText(/輸出的影片不會出現/)).toBeTruthy();
  paste('00:00:01,000 --> 00:00:02,000\n有\n\n00:00:12,000 --> 00:00:13,000\n太晚');
  expect(screen.getByText('有 1 句不在影片的時間內，不會出現。')).toBeTruthy();
});

it('opens a subtitle file and refuses other files', async () => {
  open();
  const choose = async (file: File) => act(async () => void fireEvent.change(screen.getByLabelText('字幕檔'), { target: { files: [file] } }));
  await choose(new File(['a'], 'a.txt', { type: 'text/plain' }));
  expect(screen.getByRole('alert').textContent).toContain('這裡支援 SRT、VTT');
  const file = new File(['x'], 'a.srt');
  file.arrayBuffer = async () => new TextEncoder().encode('00:00:01,000 --> 00:00:02,000\n甲').buffer as ArrayBuffer;
  await choose(file);
  expect(times()).toEqual([[1, 2, '甲']]);
  expect(screen.getByRole('button', { name: '更換字幕檔' })).toBeTruthy();
});
