/** 讀寫字幕檔：SRT、VTT、ASS、LRC、SBV。 */

export const SUBTITLE_ACCEPT = '.srt,.vtt,.ass,.ssa,.lrc,.sbv';
export const SUBTITLE_NAMES = 'SRT、VTT、ASS、LRC、SBV';
/** 可以取出字幕的影片。 */
export const SUBTITLED_VIDEO_ACCEPT = 'video/x-matroska,video/webm,video/mp4,video/quicktime,.mkv,.webm,.mp4,.m4v,.mov';
export const SUBTITLED_VIDEO_NAMES = 'MKV、MP4、MOV、WebM';

export const SUBTITLE_FORMATS = [
  { id: 'srt', name: 'SRT', type: 'application/x-subrip', note: '最通用，播放器與 YouTube 都能用' },
  { id: 'vtt', name: 'VTT', type: 'text/vtt', note: '網頁影片' },
  { id: 'ass', name: 'ASS', type: 'text/x-ssa', note: '可以設定字型與位置' },
  { id: 'lrc', name: 'LRC', type: 'application/octet-stream', note: '歌詞，只有開始時間' },
  { id: 'sbv', name: 'SBV', type: 'application/octet-stream', note: 'YouTube 舊格式' },
  { id: 'txt', name: 'TXT', type: 'text/plain', note: '純文字，沒有時間' },
] as const;
export type SubtitleFormat = (typeof SUBTITLE_FORMATS)[number]['id'];
export type TimedFormat = Exclude<SubtitleFormat, 'txt'>;

export interface SubtitleLine {
  startSec: number;
  endSec: number;
  /** 文字；粗體、斜體與底線用 `MARKS` 的字元標記。 */
  text: string;
  /** 檔案裡的寫法。存回同一種格式時照抄，樣式才不會不見。 */
  raw: string;
  /** 時間前後的其他設定，例如 VTT 的位置、ASS 的樣式。 */
  before?: string;
  after?: string;
  /** ASS 的註解，不會顯示。 */
  hidden?: boolean;
}
export interface SubtitleFile {
  format: TimedFormat;
  /** 照檔案裡的順序；字串是時間以外的內容（標題、樣式、說明）。 */
  parts: ReadonlyArray<string | SubtitleLine>;
  /** 會顯示的句子，依時間排好。 */
  lines: readonly SubtitleLine[];
  /** 沒有文字或時間不對、沒有加入的句數。 */
  skipped: number;
}

/** 粗體、斜體、底線的開始與結束。用文字裡不會出現的字元，「1 < 2」才不會和標記混在一起。 */
const MARKS = { b: ['\x01', '\x02'], i: ['\x03', '\x04'], u: ['\x05', '\x06'] } as const;
type Mark = keyof typeof MARKS;
const NAMES = Object.keys(MARKS) as Mark[];
const EACH_MARK = /[\x01-\x06]/g;
const markOf = (letter: string) => { const at = letter.charCodeAt(0) - 1; return { name: NAMES[at >> 1]!, open: at % 2 === 0 }; };
export const plainText = (text: string) => text.replace(EACH_MARK, '');

/** 補上沒有結束的標記，拿掉多餘的，頭尾的空白與空行也去掉。 */
function tidy(text: string): string {
  const open: Mark[] = [];
  let made = text.replace(EACH_MARK, (letter) => {
    const mark = markOf(letter);
    if (mark.open === open.includes(mark.name)) return '';
    if (mark.open) open.push(mark.name); else open.splice(open.indexOf(mark.name), 1);
    return letter;
  });
  for (const name of open.reverse()) made += MARKS[name][1];
  made = made.split('\n').map((line) => line.replace(/^([\x01-\x06]*)\s+/, '$1').replace(/\s+([\x01-\x06]*)$/, '$1')).filter((line) => plainText(line)).join('\n');
  // 只包著空白的標記沒有用。
  return made.replace(/\x01\x02|\x03\x04|\x05\x06/g, '');
}

const CLOCK = String.raw`(?:\d+:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?`;
const TIME_LINE = new RegExp(String.raw`^\s*(${CLOCK})\s*(?:-{1,2}>|→)\s*(${CLOCK})(.*)$`);
const SBV_LINE = /^\s*(\d+:\d{2}:\d{2}\.\d{3}),(\d+:\d{2}:\d{2}\.\d{3})\s*$/;
const LRC_TIME = /^\s*\[(\d+:\d{1,2}(?:[.:]\d{1,3})?)\]/;
/** VTT 與 LRC 在一句裡面標出每個字的時間。 */
const INNER_TIME = /<((?:\d+:)?\d{1,2}:\d{2}\.\d{2,3})>/g;
/** 只拿掉認得的標記，「1 < 2」這種文字才會留著。 */
const TAGS = /<\/?(?:[biusv]|font|c|lang|ruby|rt)(?:[\s.][^>]*)?>|\{\\[^}]*\}/gi;
const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&nbsp;': ' ', '&lrm;': '', '&rlm;': '' };

export function readClock(text: string): number {
  const [seconds, minutes = 0, hours = 0] = text.replace(',', '.').split(':').reverse().map(Number);
  return seconds! + minutes * 60 + hours * 3600;
}

/** ASS 的 `{\i1}` 換成標記，其他設定拿掉。 */
const assMarks = (text: string) => text.replace(/\{([^}]*)\}/g, (_, block: string) => Array.from(block.matchAll(/\\(?:([biu])(\d+)|r)/g), ([, name, value]) => (
  name ? MARKS[name as Mark][value === '0' ? 1 : 0] : NAMES.map((each) => MARKS[each][1]).join(''))).join(''));

function fromTags(raw: string): string {
  return tidy(raw.replace(/<(\/?)([biu])(?:\.[^>]*)?>/gi, (_, close: string, name: string) => MARKS[name.toLowerCase() as Mark][close ? 1 : 0])
    .replace(/\{\\[^}]*\}/g, assMarks).replace(INNER_TIME, '').replace(TAGS, '')
    .replace(/&(?:amp|lt|gt|nbsp|lrm|rlm);/g, (entity) => ENTITIES[entity]!));
}
function fromAss(raw: string): string {
  // `{\p1}` 之後是圖形的座標，不是文字。
  const words = raw.replace(/\{[^}]*\\p[1-9][^}]*\}[^{]*(?:\{(?![^}]*\\p0)[^}]*\}[^{]*)*/g, '');
  return tidy(assMarks(words).replace(/\\[Nn]/g, '\n').replace(/\\h/g, ' '));
}

/** 從內容認出格式；認不出來就是 null。副檔名常常是錯的，不看。 */
function formatOf(lines: readonly string[]): TimedFormat | null {
  if (/^WEBVTT/.test(lines[0] ?? '')) return 'vtt';
  if (lines.some((line) => /^Dialogue:/i.test(line))) return 'ass';
  if (lines.some((line) => TIME_LINE.test(line))) return 'srt';
  if (lines.some((line) => SBV_LINE.test(line))) return 'sbv';
  return lines.some((line) => LRC_TIME.test(line)) ? 'lrc' : null;
}

type Read = Pick<SubtitleFile, 'parts' | 'skipped'>;

/** 時間自己一行，文字在下面，空行隔開。 */
function readBlocks(source: readonly string[], format: 'srt' | 'vtt' | 'sbv'): Read {
  const pattern = format === 'sbv' ? SBV_LINE : TIME_LINE;
  const parts: Array<string | SubtitleLine> = [];
  let skipped = 0;
  let loose: string[] = [];
  const keep = () => {
    if (format === 'vtt' && loose.join('').trim()) parts.push(loose.join('\n').trim());
    loose = [];
  };
  for (let at = 0; at < source.length; at++) {
    const time = pattern.exec(source[at]!);
    if (!time) {
      if (source[at]!.trim()) loose.push(source[at]!); else keep();
      continue;
    }
    // 時間的上一行是編號或名稱，屬於這一句。
    const before = /^WEBVTT/.test(loose.at(-1) ?? '') ? undefined : loose.pop();
    keep();
    const text: string[] = [];
    // 到空行為止；有的檔案句子之間沒有空行，所以遇到下一句的編號與時間也要停。
    while (at + 1 < source.length && source[at + 1]!.trim() && !pattern.test(source[at + 1]!)
      && !(/^\s*\d+\s*$/.test(source[at + 1]!) && pattern.test(source[at + 2] ?? ''))) text.push(source[++at]!);
    const raw = text.join('\n');
    const line: SubtitleLine = { startSec: readClock(time[1]!), endSec: readClock(time[2]!), text: fromTags(raw), raw, before, after: time[3]?.trim() };
    if (line.text && line.endSec > line.startSec) parts.push(line); else skipped++;
  }
  keep();
  return { parts, skipped };
}

function readAss(source: readonly string[]): Read {
  const parts: Array<string | SubtitleLine> = [];
  let skipped = 0;
  let inEvents = false;
  let order = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
  for (const row of source) {
    if (/^\s*\[/.test(row)) inEvents = /^\s*\[events\]/i.test(row);
    const format = inEvents && /^Format:(.*)$/i.exec(row);
    if (format) order = format[1]!.split(',').map((name) => name.trim().toLowerCase());
    const event = /^(Dialogue|Comment):\s*(.*)$/i.exec(row);
    if (!event) {
      parts.push(row);
      continue;
    }
    // 文字在最後一欄，裡面可以有逗號。
    const fields = event[2]!.split(',');
    const values = [...fields.slice(0, order.length - 1), fields.slice(order.length - 1).join(',')];
    const [start, end] = [order.indexOf('start'), order.indexOf('end')];
    const raw = values.at(-1)!;
    const hidden = event[1]!.toLowerCase() === 'comment';
    const line: SubtitleLine = {
      startSec: readClock(values[start] ?? ''), endSec: readClock(values[end] ?? ''), text: hidden ? '' : fromAss(raw), raw, hidden,
      before: `${event[1]}: ${values.slice(0, start).map((value) => `${value},`).join('')}`, after: `,${values.slice(end + 1, -1).map((value) => `${value},`).join('')}`,
    };
    const timed = line.endSec > line.startSec;
    // 沒有文字的是圖形，存回 ASS 時要留著。
    if (Number.isFinite(line.startSec) && (timed || hidden)) parts.push(line.text ? line : { ...line, hidden: true });
    if (!hidden && (!timed || !raw.trim())) skipped++;
  }
  while (parts.at(-1) === '') parts.pop();
  return { parts, skipped };
}

/** 一句裡面每個字的時間也要跟著改。 */
export const moveInner = (raw: string, move: (sec: number) => number, write: (sec: number) => string) => (
  raw.replace(INNER_TIME, (_, time: string) => `<${write(Math.max(0, move(readClock(time))))}>`));

/** 最後一句沒有下一句可以決定結束時間，給它這麼久。 */
const LAST_SEC = 5;
function readLrc(source: readonly string[]): Read {
  const parts: Array<string | SubtitleLine> = [];
  const found: SubtitleLine[] = [];
  let earlier = 0;
  for (const row of source) {
    const offset = /^\s*\[offset:\s*([+-]?\d+)\s*\]/i.exec(row);
    if (offset) {
      earlier = Number(offset[1]) / 1000;
      continue;
    }
    // 副歌只寫一次，前面放好幾個時間。
    const starts: number[] = [];
    let rest = row;
    for (let time; (time = LRC_TIME.exec(rest)); rest = rest.slice(time[0].length)) starts.push(readClock(time[1]!.replace(/^(\d+:\d+):/, '$1.')));
    if (!starts.length) {
      if (row.trim()) parts.push(row.trim());
      continue;
    }
    for (const startSec of starts) found.push({ startSec, endSec: 0, text: fromTags(rest), raw: rest.trim() });
  }
  found.sort((a, b) => a.startSec - b.startSec);
  const lines = found.map((line, at) => ({
    ...line, raw: moveInner(line.raw, (sec) => sec - earlier, lrcClock), startSec: Math.max(0, line.startSec - earlier), endSec: Math.max(0, (found[at + 1]?.startSec ?? line.startSec + LAST_SEC) - earlier),
  }));
  // 沒有文字的時間只是用來清掉上一句。
  return { parts: [...parts, ...lines.filter(({ text, startSec, endSec }) => text && endSec > startSec)], skipped: 0 };
}

/** 讀字幕檔；找不到任何時間就是 null。 */
export function readSubtitles(source: string): SubtitleFile | null {
  const rows = source.replace(/^\uFEFF/, '').replace(/\0/g, '').split(/\r\n|\r|\n/);
  const format = formatOf(rows);
  if (!format) return null;
  const { parts, skipped } = format === 'ass' ? readAss(rows) : format === 'lrc' ? readLrc(rows) : readBlocks(rows, format);
  const lines = parts.filter((part): part is SubtitleLine => typeof part !== 'string' && !part.hidden)
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  return { format, parts, lines, skipped };
}

const pad = (value: number, length = 2) => String(value).padStart(length, '0');
/** 先換成最小單位再拆開，59.9996 秒才會進位成 1 分鐘。 */
function clock(sec: number, digits: 2 | 3, hourLength: number, point = '.'): string {
  const unit = 10 ** digits;
  const all = Math.max(0, Math.round(sec * unit));
  const whole = Math.floor(all / unit);
  return `${pad(Math.floor(whole / 3600), hourLength)}:${pad(Math.floor(whole / 60) % 60)}:${pad(whole % 60)}${point}${pad(all % unit, digits)}`;
}
function lrcClock(sec: number): string {
  const all = Math.max(0, Math.round(sec * 100));
  return `${pad(Math.floor(all / 6000))}:${pad(Math.floor(all / 100) % 60)}.${pad(all % 100)}`;
}
export const showClock = (sec: number) => clock(sec, 3, 2);
export const srtClock = (sec: number) => clock(sec, 3, 2, ',');
export const assClock = (sec: number) => clock(sec, 2, 1);

const withTags = (text: string) => text.replace(EACH_MARK, (letter) => { const { name, open } = markOf(letter); return `<${open ? '' : '/'}${name}>`; });
const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
const oneLine = (text: string) => plainText(text).replace(/\s*\n\s*/g, ' ');

const ASS_HEAD = `[Script Info]
ScriptType: v4.00+
WrapStyle: 0
ScaledBorderAndShadow: yes
PlayResX: 1920
PlayResY: 1080

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,64,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,3,1,2,60,60,50,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`;

/** 每一句的新時間；回傳 null 就不留。 */
export type Retime = (line: SubtitleLine) => { startSec: number; endSec: number; move: (sec: number) => number } | null;
export interface WriteOptions {
  retime: Retime;
  /** 純文字時，每句前面放開始時間。 */
  stamps: boolean;
}

const NEW_LINE = '\r\n';

/** 寫成字幕檔。格式沒變時，只改時間，樣式、位置與說明都照抄。 */
export function writeSubtitles({ format: from, parts, lines }: SubtitleFile, to: SubtitleFormat, { retime, stamps }: WriteOptions): string {
  const same = to === from;
  type Timed = SubtitleLine & { move: (sec: number) => number };
  const timed = (list: readonly SubtitleLine[]) => list.flatMap((line): Timed[] => {
    const next = retime(line);
    return next && next.endSec > 0 ? [{ ...line, ...next, startSec: Math.max(0, next.startSec) }] : [];
  });
  const loose = same ? parts.filter((part) => typeof part === 'string') : [];

  switch (to) {
    case 'srt': case 'sbv':
      return timed(lines).map(({ startSec, endSec, text, raw, after }, index) => (to === 'sbv'
        ? [`${clock(startSec, 3, 1)},${clock(endSec, 3, 1)}`, plainText(text), '']
        : [`${index + 1}`, `${srtClock(startSec)} --> ${srtClock(endSec)}${same && after ? ` ${after}` : ''}`, same ? raw : withTags(text), '']
      ).join('\n')).join('\n').replaceAll('\n', NEW_LINE);
    case 'vtt': {
      const write = (sec: number) => clock(sec, 3, 2);
      const cue = ({ startSec, endSec, text, raw, before, after, move }: Timed) => [
        ...(same && before ? [before] : []), `${write(startSec)} --> ${write(endSec)}${same && after ? ` ${after}` : ''}`,
        same ? moveInner(raw, move, write) : withTags(text.replace(/[&<>]/g, (letter) => ESCAPES[letter]!)),
      ].join('\n');
      const blocks = same ? parts.flatMap((part) => (typeof part === 'string' ? [part] : timed([part]).map(cue))) : ['WEBVTT', ...timed(lines).map(cue)];
      return `${blocks.join('\n\n')}\n`.replaceAll('\n', NEW_LINE);
    }
    case 'ass': {
      const write = (sec: number) => clock(sec, 2, 1);
      const rows = same
        ? parts.flatMap((part) => (typeof part === 'string' ? [part] : timed([part]).map(({ startSec, endSec, before, after, raw }) => `${before}${write(startSec)},${write(endSec)}${after}${raw}`)))
        : [...ASS_HEAD.split('\n'), ...timed(lines).map(({ startSec, endSec, text }) => `Dialogue: 0,${write(startSec)},${write(endSec)},Default,,0,0,0,,${text
          .replace(/\{/g, '\\{').replace(EACH_MARK, (letter) => { const { name, open } = markOf(letter); return `{\\${name}${open ? 1 : 0}}`; }).replace(/\n/g, '\\N')}`)];
      return rows.join(NEW_LINE) + NEW_LINE;
    }
    case 'lrc': {
      const rows: string[] = [...loose];
      const list = timed(lines);
      list.forEach(({ startSec, endSec, text, raw, move }, index) => {
        rows.push(`[${lrcClock(startSec)}]${same ? moveInner(raw, move, lrcClock) : oneLine(text)}`);
        // 停很久才有下一句：放一個沒有文字的時間，把這一句清掉。
        if ((list[index + 1]?.startSec ?? Infinity) - endSec >= 1) rows.push(`[${lrcClock(endSec)}]`);
      });
      return rows.join(NEW_LINE) + NEW_LINE;
    }
    case 'txt': {
      const rows: string[] = [];
      let last = { text: '', endSec: 0 };
      for (const { startSec, endSec, text } of timed(lines)) {
        const fresh: string[] = [];
        // 自動產生的字幕會把上一句再放一次，讓畫面往上捲；文字只要一次。
        for (const row of plainText(text).split('\n')) {
          if (last.text !== row || startSec > last.endSec + 0.05) fresh.push(row);
          last = { text: row, endSec };
        }
        if (fresh.length) rows.push(`${stamps ? `[${clock(startSec, 3, 2).slice(0, 8)}] ` : ''}${fresh.join(' ')}`);
      }
      return rows.join(NEW_LINE) + NEW_LINE;
    }
  }
}

/** 怎麼調整時間。句子用 `lines` 的順序指定。 */
export type Timing =
  | { kind: 'shift'; bySec: number; /** 從哪一句開始。 */ from: number }
  | { kind: 'stretch'; first: { line: number; atSec: number }; last: { line: number; atSec: number } };

/** 整份移動，或讓兩句對到指定的時間、中間照比例。 */
export function retimer(lines: readonly SubtitleLine[], timing: Timing): Retime {
  if (timing.kind === 'shift') {
    const begin = timing.from ? lines[timing.from]?.startSec ?? 0 : -Infinity;
    return (line) => {
      const move = line.startSec >= begin ? (sec: number) => sec + timing.bySec : (sec: number) => sec;
      return { startSec: move(line.startSec), endSec: move(line.endSec), move };
    };
  }
  const [a, b] = [lines[timing.first.line], lines[timing.last.line]];
  const rate = a && b ? (timing.last.atSec - timing.first.atSec) / (b.startSec - a.startSec) : NaN;
  if (!(rate > 0 && Number.isFinite(rate))) return ({ startSec, endSec }) => ({ startSec, endSec, move: (sec) => sec });
  const move = (sec: number) => timing.first.atSec + (sec - a!.startSec) * rate;
  return (line) => ({ startSec: move(line.startSec), endSec: move(line.endSec), move });
}
