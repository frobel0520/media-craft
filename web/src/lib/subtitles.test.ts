import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeSubtitles } from './subtitle-encoding';
import { parseSubtitles, subtitlePainter, textAt, wrapText, writeSrt } from './subtitles';
import { overlayPainter, splitFrame } from './video-overlay';

const SRT = '\uFEFF1\r\n00:00:01,000 --> 00:00:03,500\r\n第一句\r\n第二行\r\n\r\n2\r\n00:01:04,250 --> 00:01:06,000\r\n<i>1 < 2</i> &amp; {\\an8}好\r\n';

describe('parseSubtitles', () => {
  it('reads SRT, keeps line breaks and drops the styling', () => {
    expect(parseSubtitles(SRT)).toEqual({
      cues: [{ startSec: 1, endSec: 3.5, text: '第一句\n第二行' }, { startSec: 64.25, endSec: 66, text: '1 < 2 & 好' }], skipped: 0,
    });
  });

  it('reads VTT with settings, notes and names', () => {
    const vtt = 'WEBVTT\n\nNOTE 說明\n\nSTYLE\n::cue { color: red }\n\nintro\n00:02.000 --> 00:04.000 line:0 align:start\n<v 小明>你好</v>\n\n01:00:00.000 --> 01:00:01.000\n一小時';
    expect(parseSubtitles(vtt).cues).toEqual([{ startSec: 2, endSec: 4, text: '你好' }, { startSec: 3600, endSec: 3601, text: '一小時' }]);
  });

  it('separates sentences without a blank line, keeps numbers that are text, and sorts by time', () => {
    const { cues } = parseSubtitles('2\n00:00:05,000 --> 00:00:06,000\n2026\n1\n00:00:01,000 --> 00:00:02,000\n早\n00:00:03,000 --> 00:00:04,000\n中');
    expect(cues.map(({ text }) => text)).toEqual(['早', '中', '2026']);
  });

  it('counts the sentences it cannot use', () => {
    expect(parseSubtitles('00:00:03,000 --> 00:00:01,000\n反了\n\n00:00:04,000 --> 00:00:05,000\n\n')).toEqual({ cues: [], skipped: 2 });
    expect(parseSubtitles('只有文字')).toEqual({ cues: [], skipped: 0 });
  });

  it('reads back what it writes, without sentences moved before the start', () => {
    const { cues } = parseSubtitles(SRT);
    expect(writeSrt(cues)).toBe('1\n00:00:01,000 --> 00:00:03,500\n第一句\n第二行\n\n2\n00:01:04,250 --> 00:01:06,000\n1 < 2 & 好\n');
    expect(parseSubtitles(writeSrt(cues)).cues).toEqual(cues);
    expect(writeSrt([{ startSec: -3, endSec: -1, text: '沒了' }, { startSec: -1, endSec: 1, text: '留著' }])).toBe('1\n00:00:00,000 --> 00:00:01,000\n留著\n');
  });
});

it('recognises the encodings old subtitle files use', () => {
  const big5 = [0xa7, 0x41, 0xa6, 0x6e, 0xa1, 0x41, 0xa7, 0xda, 0xac, 0x4f, 0xa4, 0x48];
  const gb = [0xc4, 0xe3, 0xba, 0xc3, 0xa3, 0xac, 0xce, 0xd2, 0xca, 0xc7, 0xc8, 0xcb];
  expect(decodeSubtitles(Uint8Array.from(big5)).text).toBe('你好，我是人');
  expect(decodeSubtitles(Uint8Array.from(gb)).text).toBe('你好，我是人');
  expect(decodeSubtitles(new TextEncoder().encode('你好')).text).toBe('你好');
  expect(decodeSubtitles(Uint8Array.from([0xff, 0xfe, 0x60, 0x4f, 0x7d, 0x59])).text).toContain('你好');
});

it('shows each sentence only during its time and stacks the ones that overlap', () => {
  const cues = [{ startSec: 1, endSec: 3, text: '甲' }, { startSec: 2, endSec: 4, text: '乙' }];
  expect([0.9, 1, 2, 3, 4].map((at) => textAt(cues, at))).toEqual(['', '甲', '甲\n乙', '乙', '']);
});

describe('wrapText', () => {
  const wide = (text: string) => Array.from(text).reduce((sum, letter) => sum + (letter.charCodeAt(0) > 255 ? 2 : 1), 0);

  it('keeps words whole and punctuation off the start of a line', () => {
    expect(wrapText('hello big world', 9, wide)).toEqual(['hello big', 'world']);
    for (const line of wrapText('今天天氣很好，我們一起去「公園」玩吧！', 14, wide)) expect(line).not.toMatch(/^[，」！]|「$/);
  });

  it('makes the lines about the same length instead of leaving one word alone', () => {
    expect(wrapText('一二三四五六七八九十甲', 20, wide)).toEqual(['一二三四五六', '七八九十甲']);
    expect(wrapText('剛好一行', 20, wide)).toEqual(['剛好一行']);
  });

  it('breaks a word that is longer than a line and keeps the breaks people typed', () => {
    expect(wrapText('abcdefghij', 4, wide).join('')).toBe('abcdefghij');
    expect(Math.max(...wrapText('abcdefghij', 4, wide).map(wide))).toBeLessThanOrEqual(4);
    expect(wrapText('上\n下', 20, wide)).toEqual(['上', '下']);
  });
});

describe('painting', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('draws a sentence once however many frames show it', () => {
    const fillText = vi.fn();
    vi.stubGlobal('OffscreenCanvas', class {
      getContext() {
        return new Proxy({ canvas: 'layer' }, {
          get: (target, name) => (name === 'canvas' ? target.canvas : name === 'fillText' ? fillText : name === 'measureText' ? () => ({ width: 50 }) : () => undefined), set: () => true,
        });
      }
    });
    const subtitles = { cues: [{ startSec: 1, endSec: 2, text: '甲' }, { startSec: 2, endSec: 3, text: '乙' }], style: { look: 'white', scale: 6, place: 'bottom', inset: 6 } } as const;
    const drawImage = vi.fn();
    const context = { drawImage } as unknown as CanvasRenderingContext2D;
    const paint = subtitlePainter(subtitles, 640, 360);
    for (const at of [0, 1, 1.5, 1.9, 2, 2.5, 3]) paint(context, at);
    expect(fillText.mock.calls.map(([text]) => text)).toEqual(['甲', '乙']);
    expect(drawImage).toHaveBeenCalledTimes(5);

    const size = { width: 640, height: 360 };
    const nothing = { color: null, redactions: [], mark: null, subtitles: null, rotation: 0, flipH: false, flipV: false, crop: null } as const;
    expect(overlayPainter(nothing, size, size)).toBeNull();
    expect(overlayPainter({ ...nothing, subtitles }, size, size)!.changes).toEqual([1, 2, 2, 3]);
  });

  it('cuts a long still frame where a sentence starts or ends', () => {
    expect(splitFrame(1, 4, [3, 0.5, 2, 2, 5, 9])).toEqual([1, 2, 3]);
    expect(splitFrame(1, 1 / 30, [1.015])).toEqual([1]);
  });
});
