import { describe, expect, it } from 'vitest';
import { plainText, readClock, readSubtitles, retimer, writeSubtitles, type SubtitleFormat, type Timing } from './subtitle-file';

const STILL: Timing = { kind: 'shift', bySec: 0, from: 0 };
function convert(source: string, to: SubtitleFormat, timing: Timing = STILL, stamps = false): string {
  const file = readSubtitles(source)!;
  return writeSubtitles(file, to, { retime: retimer(file.lines, timing), stamps }).replaceAll('\r\n', '\n');
}
const plain = (source: string) => readSubtitles(source)!.lines.map(({ startSec, endSec, text }) => [startSec, endSec, plainText(text)]);

const SRT = '1\n00:00:01,000 --> 00:00:03,500\n<i>第一句</i>\n第二行\n\n2\n00:01:04,250 --> 00:01:06,000\n{\\an8}<font color="#ff0000">1 < 2</font> & 3\n';
const VTT = 'WEBVTT - 標題\n\nSTYLE\n::cue { color: red }\n\nNOTE 說明\n\nintro\n00:02.000 --> 00:04.000 line:0 align:start\n<v 小明>你<00:03.000>好</v> &lt;b&gt;\n\n01:00:00.000 --> 01:00:01.000\n一小時\n';
const ASS = `[Script Info]
Title: 測試
PlayResX: 1280

[V4+ Styles]
Format: Name, Fontname
Style: 上方,標楷體

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Comment: 0,0:00:00.00,0:00:01.00,上方,,0,0,0,,註解
Dialogue: 0,0:00:05.50,0:00:07.00,上方,小明,0,0,0,,{\\pos(10,20)\\i1}你好, 早安{\\i0}\\N第二行
Dialogue: 1,0:00:01.00,0:00:02.00,上方,,0,0,0,,{\\p1}m 0 0 l 10 0 10 10{\\p0}
Dialogue: 0,0:00:02.00,0:00:03.00,上方,,0,0,0,,{\\blur5\\b1}先{\\r}來

[Fonts]
fontname: a.ttf
`;
const LRC = '[ti:歌名]\n[offset:500]\n[00:10.50][00:30.50]副歌<00:11.00>唱\n[00:20.5]主歌\n[00:25.00]\n';

describe('readSubtitles', () => {
  it('reads each format by its content', () => {
    expect([SRT, VTT, ASS, LRC, '0:00:01.000,0:00:02.000\n嗨\n', '只有文字'].map((source) => readSubtitles(source)?.format)).toEqual(['srt', 'vtt', 'ass', 'lrc', 'sbv', undefined]);
    expect(plain(SRT)).toEqual([[1, 3.5, '第一句\n第二行'], [64.25, 66, '1 < 2 & 3']]);
    expect(plain(VTT)).toEqual([[2, 4, '你好 <b>'], [3600, 3601, '一小時']]);
    expect(plain('0:00:01.000,0:00:02.500\n嗨\n哈囉\n\n0:00:03.000,0:00:04.000\n再見')).toEqual([[1, 2.5, '嗨\n哈囉'], [3, 4, '再見']]);
  });

  it('reads the words of ASS without drawings, comments and effects', () => {
    expect(plain(ASS)).toEqual([[2, 3, '先來'], [5.5, 7, '你好, 早安\n第二行']]);
    expect(readSubtitles(ASS)!.skipped).toBe(0);
  });

  it('repeats a chorus, applies the offset and ends each lyric at the next one', () => {
    expect(plain(LRC)).toEqual([[10, 20, '副歌唱'], [20, 24.5, '主歌'], [30, 35, '副歌唱']]);
    expect(plain('[01:02:50]舊寫法\n[01:04]沒有小數')).toEqual([[62.5, 64, '舊寫法'], [64, 69, '沒有小數']]);
  });

  it('counts what it cannot use', () => {
    expect(readSubtitles('00:00:03,000 --> 00:00:01,000\n反了\n\n00:00:04,000 --> 00:00:05,000\n\n')).toMatchObject({ lines: [], skipped: 2 });
  });
});

describe('writeSubtitles', () => {
  it('keeps bold, italic and underline between formats, and escapes what the format reserves', () => {
    expect(convert(SRT, 'vtt')).toBe('WEBVTT\n\n00:00:01.000 --> 00:00:03.500\n<i>第一句</i>\n第二行\n\n00:01:04.250 --> 00:01:06.000\n1 &lt; 2 &amp; 3\n');
    expect(convert(ASS, 'srt')).toBe('1\n00:00:02,000 --> 00:00:03,000\n<b>先</b>來\n\n2\n00:00:05,500 --> 00:00:07,000\n<i>你好, 早安</i>\n第二行\n');
    expect(convert(SRT, 'ass')).toContain('Dialogue: 0,0:00:01.00,0:00:03.50,Default,,0,0,0,,{\\i1}第一句{\\i0}\\N第二行\n');
    expect(plain(convert(SRT, 'ass'))).toEqual(plain(SRT));
    expect(plain(convert(SRT, 'sbv'))).toEqual(plain(SRT));
  });

  it('closes tags that were never closed', () => {
    expect(convert('WEBVTT\n\n00:01.000 --> 00:02.000\n<b><i>兩種</b>', 'srt')).toBe('1\n00:00:01,000 --> 00:00:02,000\n<b><i>兩種</b></i>\n');
    expect(convert('WEBVTT\n\n00:01.000 --> 00:02.000\n<i> </i>有字', 'srt')).toContain('\n有字\n');
  });

  it('changes only the times when the format stays the same', () => {
    const later: Timing = { kind: 'shift', bySec: 1.5, from: 0 };
    expect(convert(SRT, 'srt')).toBe(SRT);
    expect(convert(SRT, 'srt', later)).toBe(SRT.replace('00:00:01,000 --> 00:00:03,500', '00:00:02,500 --> 00:00:05,000').replace('00:01:04,250 --> 00:01:06,000', '00:01:05,750 --> 00:01:07,500'));
    expect(convert(VTT, 'vtt', later)).toBe(VTT.replace('00:02.000 --> 00:04.000', '00:00:03.500 --> 00:00:05.500').replace('<00:03.000>', '<00:00:04.500>').replace('01:00:00.000 --> 01:00:01.000', '01:00:01.500 --> 01:00:02.500'));
    expect(convert(ASS, 'ass')).toBe(ASS);
    const moved = convert(ASS, 'ass', later);
    expect(moved).toContain('Comment: 0,0:00:01.50,0:00:02.50,上方,,0,0,0,,註解\nDialogue: 0,0:00:07.00,0:00:08.50,上方,小明,0,0,0,,{\\pos(10,20)\\i1}你好, 早安{\\i0}\\N第二行\nDialogue: 1,0:00:02.50,0:00:03.50');
    expect(moved.split('\n')).toHaveLength(ASS.split('\n').length);
    expect(convert(LRC, 'lrc', later)).toBe('[ti:歌名]\n[00:11.50]副歌<00:12.00>唱\n[00:21.50]主歌\n[00:26.00]\n[00:31.50]副歌<00:12.00>唱\n[00:36.50]\n');
  });

  it('writes lyrics on one line and clears them during a long pause', () => {
    expect(convert(SRT, 'lrc')).toBe('[00:01.00]第一句 第二行\n[00:03.50]\n[01:04.25]1 < 2 & 3\n[01:06.00]\n');
  });

  it('writes plain text without the lines that roll up in automatic captions', () => {
    const rolling = 'WEBVTT\n\n00:01.000 --> 00:03.000\n \nhello<00:01.500><c> world</c>\n\n00:03.000 --> 00:03.010\nhello world\n \n\n00:03.010 --> 00:05.000\nhello world\nnice<00:04.000><c> day</c>\n\n00:09.000 --> 00:10.000\nnice day\n';
    expect(convert(rolling, 'txt')).toBe('hello world\nnice day\nnice day\n');
    expect(convert(SRT, 'txt', STILL, true)).toBe('[00:00:01] 第一句 第二行\n[00:01:04] 1 < 2 & 3\n');
  });

  it('rounds up to the next minute instead of writing 60 seconds', () => {
    expect(convert('00:59.996 --> 01:59.999\n甲', 'ass')).toContain('0:01:00.00,0:02:00.00');
  });
});

describe('retimer', () => {
  const four = [1, 10, 20, 40].map((at) => `00:00:${String(at).padStart(2, '0')},000 --> 00:00:${String(at + 2).padStart(2, '0')},000\n第 ${at} 秒\n`).join('\n');
  const starts = (timing: Timing) => plain(convert(four, 'srt', timing)).map(([start]) => start);

  it('drops sentences moved before the beginning', () => {
    expect(plain(convert(four, 'srt', { kind: 'shift', bySec: -4, from: 0 }))).toEqual([[6, 8, '第 10 秒'], [16, 18, '第 20 秒'], [36, 38, '第 40 秒']]);
    expect(plain(convert(four, 'srt', { kind: 'shift', bySec: -2, from: 0 }))[0]).toEqual([0, 1, '第 1 秒']);
  });

  it('moves only the sentences after a chosen one', () => {
    expect(starts({ kind: 'shift', bySec: 5, from: 2 })).toEqual([1, 10, 25, 45]);
  });

  it('puts two sentences at the given times and the others in between', () => {
    expect(starts({ kind: 'stretch', first: { line: 1, atSec: 12 }, last: { line: 3, atSec: 45 } })).toEqual([2.1, 12, 23, 45]);
    expect(starts({ kind: 'stretch', first: { line: 3, atSec: 45 }, last: { line: 1, atSec: 12 } })).toEqual([2.1, 12, 23, 45]);
  });

  it('leaves the times alone when the two sentences cannot be used', () => {
    expect(starts({ kind: 'stretch', first: { line: 1, atSec: 12 }, last: { line: 1, atSec: 45 } })).toEqual([1, 10, 20, 40]);
    expect(starts({ kind: 'stretch', first: { line: 1, atSec: 45 }, last: { line: 3, atSec: 12 } })).toEqual([1, 10, 20, 40]);
  });
});

it('reads a typed time', () => {
  expect(['1:02:03.5', '1:23', '90', '0:05,25'].map(readClock)).toEqual([3723.5, 83, 90, 5.25]);
});
