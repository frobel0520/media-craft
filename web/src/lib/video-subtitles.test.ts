import { deflateSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';
import { languageName, readVideoSubtitles, trackBytes, trackNames, type EmbeddedTrack } from './video-subtitles';

const text = (value: string) => Array.from(new TextEncoder().encode(value));
const big = (value: number, size: number) => Array.from({ length: size }, (_, at) => Math.floor(value / 256 ** (size - 1 - at)) % 256);
const read = (bytes: number[], signal = new AbortController().signal, onProgress = () => undefined as void) => (
  readVideoSubtitles(new Blob([Uint8Array.from(bytes)]), { signal, onProgress }));
const show = (track: EmbeddedTrack) => new TextDecoder().decode(trackBytes(track)).replaceAll('\r\n', '\n');

// ---- Matroska ----
const element = (id: number, body: number[], open = false) => [...big(id, Math.ceil(Math.log2(id + 1) / 8)), ...(open ? [0x01, ...Array(7).fill(0xff) as number[]] : [0x40 | (body.length >> 8), body.length & 255]), ...body];
const entry = (number: number, codec: string, ...more: number[][]) => element(0xae, [...element(0xd7, [number]), ...element(0x83, [17]), ...element(0x86, text(codec)), ...more.flat()]);
/** 一句：第幾軌、離這一群的開頭多久、內容。 */
const block = (track: number, time: number, body: number[], duration?: number, ...more: number[][]) => {
  const inside = [0x80 | track, ...big(time < 0 ? time + 65_536 : time, 2), 0, ...body];
  return duration === undefined ? element(0xa3, inside) : element(0xa0, [...element(0xa1, inside), ...element(0x9b, big(duration, 2)), ...more.flat()]);
};
const mkv = (tracks: number[][], clusters: Array<[time: number, blocks: number[][]]>, open = false) => [
  ...element(0x1a45dfa3, element(0x4282, text('matroska'))),
  ...element(0x18538067, [
    ...element(0x1549a966, element(0x2ad7b1, big(1_000_000, 3))), ...element(0x1654ae6b, tracks.flat()),
    ...clusters.flatMap(([time, blocks]) => element(0x1f43b675, [...element(0xe7, big(time, 3)), ...blocks.flat()], open)),
  ], true),
];
const video = [0xae, 0x46, 0x00, ...element(0xd7, [1]), ...element(0x83, [1]), ...element(0x86, text('V_VP8'))];
video[1] = 0x40 | 0;
video[2] = video.length - 3;

it('reads the sentences of every track, skipping pictures and sound', async () => {
  const { tracks, pictures, unknown, broken } = await read(mkv([
    video, entry(2, 'S_TEXT/UTF8', element(0x22b59c, text('chi')), element(0x536e, text('繁體'))), entry(3, 'S_HDMV/PGS'), entry(4, 'S_TEXT/USF'),
    entry(5, 'S_TEXT/UTF8', element(0x22b59d, text('ja')), element(0x55aa, [1]), element(0x55ab, [1])),
  ], [
    [0, [block(1, 0, Array(300).fill(7) as number[]), block(2, 1000, text('第一句\r\n\r\n第二行\n'), 1500), block(5, 1000, text('一'))]],
    [70_000, [block(2, -500, text('在這一群以前'), 400), block(1, 0, Array(300).fill(7) as number[]), block(5, 2000, text('二')), block(2, 900, text(' \n'), 100)]],
  ], true));
  expect([tracks.length, pictures, unknown, broken]).toEqual([2, 1, 1, false]);
  expect(tracks.map(({ language, title, forced, described }) => [language, title, forced, described])).toEqual([['chi', '繁體', false, false], ['ja', '', true, true]]);
  // 空白的行會把一句切成兩句，所以拿掉；空的一句不寫。
  expect(show(tracks[0]!)).toBe('1\n00:00:01,000 --> 00:00:02,500\n第一句\n第二行\n\n2\n00:01:09,500 --> 00:01:09,900\n在這一群以前\n\n');
  // 沒有寫結束時間：到下一句為止，最後一句 5 秒。
  expect(show(tracks[1]!)).toBe('1\n00:00:01,000 --> 00:01:12,000\n一\n\n2\n00:01:12,000 --> 00:01:17,000\n二\n\n');
});

it('puts ASS lines back in their own order with their styles', async () => {
  const head = '[Script Info]\nTitle: x\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n\n';
  const { tracks } = await read(mkv([entry(1, 'S_TEXT/ASS', element(0x63a2, text(head))), entry(2, 'S_TEXT/SSA')], [
    [0, [block(1, 1000, text('1,5,Top,,0,0,0,,{\\i1}早\\N的, 有逗號'), 2000), block(1, 5000, text('0,0,Default,旁白,0,0,0,,晚的'), 1230), block(2, 0, text('0,,Default,,0,0,0,,舊'), 1000)]],
  ]));
  expect(show(tracks[0]!)).toBe(`${head.trimEnd()}\nDialogue: 0,0:00:05.00,0:00:06.23,Default,旁白,0,0,0,,晚的\nDialogue: 5,0:00:01.00,0:00:03.00,Top,,0,0,0,,{\\i1}早\\N的, 有逗號\n`);
  expect(show(tracks[1]!)).toContain('[Events]\nFormat: Layer,');
  expect(show(tracks[1]!)).toContain('Dialogue: Marked=0,0:00:00.00,0:00:01.00,Default,,0,0,0,,舊\n');
});

it('keeps the place and the name of WebVTT sentences', async () => {
  const added = (value: string) => element(0x75a1, element(0xa6, element(0xa5, text(value))));
  const { tracks } = await read(mkv([entry(1, 'S_TEXT/WEBVTT', element(0x63a2, text('WEBVTT\n\nSTYLE\n::cue { color: red }'))), entry(2, 'D_WEBVTT/SUBTITLES')], [
    [60_000, [block(1, 0, text('一<00:00:01.000>二'), 2000, added('line:0\nintro')), block(2, 0, text('name\nalign:start\n三\n四'), 1000)]],
  ]));
  expect(show(tracks[0]!)).toBe('WEBVTT\n\nSTYLE\n::cue { color: red }\n\nintro\n00:01:00.000 --> 00:01:02.000 line:0\n一<00:01:01.000>二\n\n');
  expect(show(tracks[1]!)).toBe('WEBVTT\n\nname\n00:01:00.000 --> 00:01:01.000 align:start\n三\n四\n\n');
});

it('opens compressed sentences and reports damaged ones', async () => {
  const packed = (...settings: number[][]) => element(0x6d80, element(0x6240, element(0x5034, settings.flat())));
  const { tracks, unknown, broken } = await read(mkv([
    entry(1, 'S_TEXT/UTF8', packed()), entry(2, 'S_TEXT/UTF8', packed(element(0x4254, [3]), element(0x4255, text('嗨')))), entry(3, 'S_TEXT/UTF8', packed(element(0x4254, [1]))),
  ], [[0, [block(1, 0, Array.from(deflateSync('壓縮過')), 1000), block(2, 0, text('，你好'), 1000), block(1, 1000, text('壞掉'), 1000)]]]));
  expect([unknown, broken]).toEqual([1, true]);
  expect(show(tracks[0]!)).toBe('1\n00:00:00,000 --> 00:00:01,000\n壓縮過\n\n');
  expect(show(tracks[1]!)).toContain('嗨，你好');
});

it('gives what it has when the file ends early, and stops when asked', async () => {
  const whole = mkv([entry(1, 'S_TEXT/UTF8')], [[0, [block(1, 0, text('留下'), 1000), block(1, 2000, text('斷掉的一句'), 1000)]]], true);
  const cut = await read(whole.slice(0, -8));
  expect(cut.broken).toBe(true);
  expect(cut.tracks[0]!.cues).toHaveLength(1);
  await expect(read(whole, AbortSignal.abort())).rejects.toThrow();
  const progress = vi.fn();
  await read(whole, undefined, progress);
  expect(progress).toHaveBeenCalled();
  await expect(read(text('不是影片的檔案'))).rejects.toThrow('只能讀 MKV、MP4、MOV、WebM 裡的字幕');
});

// ---- MP4 ----
const box = (kind: string, ...body: number[][]) => { const inside = body.flat(); return [...big(inside.length + 8, 4), ...text(kind), ...inside]; };
const zeros = (length: number) => Array(length).fill(0) as number[];
const table = (kind: string, rows: number[][], ...before: number[][]) => box(kind, zeros(4), ...before, big(rows.length, 4), ...rows.map((row) => row.flatMap((value) => big(value, 4))));
interface Mp4Track { id: number; setup: number[]; handler?: string; name?: string; language?: number; samples: Array<[length: number, data: number[]]>; edits?: number[][]; more?: number[] }
/** 每一句自己一塊，內容接在目錄後面。 */
function mp4(tracks: Mp4Track[]) {
  const make = (from: number) => {
    let at = from;
    const places = (samples: Mp4Track['samples']) => samples.map(([, data]) => [(at += data.length) - data.length]);
    return box('moov', box('mvhd', zeros(12), big(1000, 4), zeros(80)), ...tracks.map((track) => {
      const { id, setup, handler = 'sbtl', name = 'SubtitleHandler', language = 0x7fff, samples, edits, more = [] } = track;
      const listed = box('stbl', box('stsd', zeros(4), big(1, 4), setup), table('stts', samples.map(([length]) => [1, length])), table('stsc', [[1, 1, 1]]),
        table('stsz', samples.map(([, data]) => [data.length]), zeros(4)), table('stco', places(samples)));
      const media = box('mdia', box('mdhd', zeros(12), big(500, 4), zeros(4), big(language, 2), zeros(2)), box('hdlr', zeros(8), text(handler), zeros(12), text(name), [0]), box('minf', listed));
      return box('trak', box('tkhd', zeros(12), big(id, 4), zeros(68)), more, edits ? box('edts', table('elst', edits)) : [], media);
    }));
  };
  const head = box('ftyp', text('isom'), zeros(4));
  return [...head, ...make(head.length + make(0).length + 8), ...box('mdat', tracks.flatMap(({ samples }) => samples.flatMap(([, data]) => data)))];
}
const tx3g = box('tx3g', zeros(38));
const said = (value: string, ...more: number[][]) => [...big(text(value).length, 2), ...text(value), ...more.flat()];

it('reads MP4 text with italics, late starts and the language', async () => {
  const chinese = [26, 8, 15].reduce((code, letter) => code * 32 + letter, 0);
  const { tracks, pictures, unknown } = await read(mp4([
    { id: 1, setup: tx3g, language: chinese, name: '導演評論', samples: [[500, [0, 0]], [1000, said('早安')], [500, said('斜的字', box('styl', big(1, 2), [0, 0, 0, 2, 0, 1, 2, 18, 255, 255, 255, 255]))]], edits: [[2000, 0xffffffff, 65_536], [4000, 0, 65_536]] },
    { id: 2, setup: tx3g, handler: 'text', samples: [[500, said('第一章')]] },
    { id: 3, setup: box('mp4s', zeros(20)), handler: 'subp', samples: [[500, [1, 2, 3]]] },
    { id: 4, setup: box('stpp', zeros(20)), handler: 'subt', samples: [[500, [1, 2, 3]]] },
    { id: 5, setup: tx3g, samples: [[500, [...big(6, 2), 0xfe, 0xff, 0x4f, 0x60, 0x59, 0x7d]]], more: box('tref', box('chap', big(2, 4))) },
  ]));
  expect([tracks.length, pictures, unknown]).toEqual([2, 1, 1]);
  expect([tracks[0]!.language, tracks[0]!.title, tracks[1]!.language, tracks[1]!.title]).toEqual(['zho', '導演評論', '', '']);
  expect(show(tracks[0]!)).toBe('1\n00:00:03,000 --> 00:00:05,000\n早安\n\n2\n00:00:05,000 --> 00:00:06,000\n<i>斜的</i>字\n\n');
  expect(show(tracks[1]!)).toContain('你好');
});

it('joins MP4 WebVTT sentences that were cut where they overlap', async () => {
  const cue = (id: string, payload: string) => box('vttc', box('iden', text(id)), box('sttg', text('line:0')), box('payl', text(payload)));
  const { tracks } = await read(mp4([{ id: 1, setup: box('wvtt', zeros(8), box('vttC', text('WEBVTT'))), handler: 'text', samples: [
    [500, cue('a', '長的一句')], [500, [...cue('a', '長的一句'), ...cue('b', '插進來')]], [500, box('vtte')], [500, cue('a', '長的一句')],
  ] }]));
  expect(show(tracks[0]!)).toBe('WEBVTT\n\na\n00:00:00.000 --> 00:00:02.000 line:0\n長的一句\n\nb\n00:00:01.000 --> 00:00:02.000 line:0\n插進來\n\na\n00:00:03.000 --> 00:00:04.000 line:0\n長的一句\n\n');
});

it('names the files so that players know the language', () => {
  const track = (language: string, title = '', forced = false) => ({ language, title, forced }) as EmbeddedTrack;
  expect(trackNames('電影.mkv', [track('chi')])).toEqual(['電影']);
  expect(trackNames('電影.mkv', [track('chi'), track('eng'), track('eng', '', true), track('und', '評論')])).toEqual(['電影.zh', '電影.en', '電影.en.forced', '電影.評論']);
  expect(trackNames('a.b.mp4', [track('zh', '繁/體: 中文'), track('zh', '簡體')])).toEqual(['a.b.zh.繁 體 中文', 'a.b.zh.簡體']);
  expect(['chi', 'jpn', 'zh-Hant', 'und', '', '??'].map(languageName)).toEqual(['中文', '日文', '繁體中文', '', '', '']);
});
