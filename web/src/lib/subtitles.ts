/** 一句字幕。時間以原本的影片為準，不受剪片段與變速影響。 */
export interface Cue {
  startSec: number;
  endSec: number;
  text: string;
}

export interface SubtitleStyle {
  look: 'white' | 'yellow' | 'box';
  /** 文字大小占畫面短邊的百分比，橫式和直式看起來才會一樣大。 */
  scale: number;
  place: 'bottom' | 'top';
  /** 離畫面邊緣多遠，占畫面高度的百分比。 */
  inset: number;
}

export interface Subtitles {
  /** 依開始時間排好。 */
  cues: readonly Cue[];
  style: SubtitleStyle;
}

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export const SUBTITLE_ACCEPT = '.srt,.vtt';
export const SUBTITLE_MAX_BYTES = 2 * 1024 * 1024;
export const CUE_MAX_TEXT = 300;

const TIME = String.raw`((?:\d+:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?)`;
const TIME_LINE = new RegExp(String.raw`^\s*${TIME}\s*(?:-{1,2}>|→)\s*${TIME}`);
/** 字幕檔裡的樣式標記；只拿掉認得的，「1 < 2」這種文字才會留著。 */
const TAGS = /<\/?(?:[biusv]|font|c|lang|ruby|rt)(?:[\s.][^>]*)?>|<(?:\d+:)?\d{1,2}:\d{2}\.\d{3}>|\{\\[^}]*\}/gi;
const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&nbsp;': ' ', '&lrm;': '', '&rlm;': '' };

function readTime(text: string): number {
  const [seconds, minutes, hours = 0] = text.replace(',', '.').split(':').reverse().map(Number);
  return seconds + minutes * 60 + hours * 3600;
}

export const cleanCueText = (text: string) =>
  text.split('\n').map((line) => line.trim()).filter(Boolean).join('\n').slice(0, CUE_MAX_TEXT);

export const sortCues = <T extends Cue>(cues: readonly T[]) => [...cues].sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);

/** 讀 SRT 或 VTT。`skipped` 是沒有文字或時間不對、沒有加入的句數。 */
export function parseSubtitles(source: string): { cues: Cue[]; skipped: number } {
  const lines = source.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const cues: Cue[] = [];
  let skipped = 0;
  for (let index = 0; index < lines.length; index++) {
    const time = TIME_LINE.exec(lines[index]!);
    if (!time) continue;
    const text: string[] = [];
    // 到空行為止；有的檔案句子之間沒有空行，所以遇到下一句的編號與時間也要停。
    while (index + 1 < lines.length && lines[index + 1]!.trim() && !TIME_LINE.test(lines[index + 1]!)
      && !(/^\s*\d+\s*$/.test(lines[index + 1]!) && TIME_LINE.test(lines[index + 2] ?? ''))) text.push(lines[++index]!);
    const cue = {
      startSec: readTime(time[1]!), endSec: readTime(time[2]!),
      text: cleanCueText(text.join('\n').replace(TAGS, '').replace(/&(?:amp|lt|gt|nbsp|lrm|rlm);/g, (entity) => ENTITIES[entity]!)),
    };
    if (cue.text && cue.endSec > cue.startSec) cues.push(cue);
    else skipped++;
  }
  return { cues: sortCues(cues), skipped };
}

function writeTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const pad = (value: number, length = 2) => String(value).padStart(length, '0');
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

export const writeSrt = (cues: readonly Cue[]) => cues
  .filter(({ endSec }) => endSec > 0)
  .map(({ startSec, endSec, text }, index) => `${index + 1}\n${writeTime(startSec)} --> ${writeTime(endSec)}\n${text}\n`)
  .join('\n');

/** 字幕檔的編碼：舊的繁體字幕多半是 Big5，簡體是 GB 18030，兩者都不會註明。 */
export function decodeSubtitleFile(bytes: Uint8Array): string {
  const [first, second] = bytes;
  if (first === 0xff && second === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (first === 0xfe && second === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Big5 的常用字集中在 A4–C6；簡體編碼的常用字有一半在這個範圍外。
    let common = 0;
    let rare = 0;
    for (let index = 0; index < bytes.length; index++) {
      const lead = bytes[index]!;
      if (lead < 0x80) continue;
      index++;
      if (lead >= 0xa4 && lead <= 0xc6) common++;
      else if (lead < 0xa1 || lead > 0xa3) rare++;
    }
    return new TextDecoder(rare > (common + rare) * 0.15 ? 'gb18030' : 'big5').decode(bytes);
  }
}

/** 這個時間要出現的文字；時間重疊的句子上下排在一起。 */
export function textAt(cues: readonly Cue[], timeSec: number): string {
  const texts: string[] = [];
  for (const { startSec, endSec, text } of cues) {
    if (startSec > timeSec) break;
    if (timeSec < endSec) texts.push(text);
  }
  return texts.join('\n');
}

const OPENING = '「『（《〈【〔“‘(\\[';
const CLOSING = '，。！？、；：」』）》〉】〕”’…—～ー％,.!?;:)\\]%';
const WIDE = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Bopomofo}\\u3000-\\u303f\\uff00-\\uffef';
/** 可以換行的最小單位：英文整個字，中文一個字；標點跟著前後的字，不會落在行首或行尾。 */
const PIECES = new RegExp(`\\s+|[${OPENING}]*[${WIDE}][${CLOSING}]*|[^\\s${WIDE}]+[${CLOSING}]*`, 'gu');

const letters = (text: string) => ('Segmenter' in Intl
  ? Array.from(new Intl.Segmenter('zh-Hant', { granularity: 'grapheme' }).segment(text), ({ segment }) => segment) : Array.from(text));

function fillLines(text: string, maxWidth: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const piece of text.match(PIECES) ?? []) {
    if (measure((line + piece).trimEnd()) <= maxWidth) {
      line += piece;
      continue;
    }
    if (line.trim()) lines.push(line.trimEnd());
    line = '';
    // 一個字就比整行長：只好拆開。
    for (const letter of measure(piece.trim()) > maxWidth ? letters(piece.trim()) : [piece.trimStart()]) {
      if (line && measure(line + letter) > maxWidth) {
        lines.push(line);
        line = '';
      }
      line += letter;
    }
  }
  return line.trim() ? [...lines, line.trimEnd()] : lines;
}

/** 太長的句子換行，而且每行差不多長，不會最後一行只剩一個字。 */
export function wrapText(text: string, maxWidth: number, measure: (text: string) => number): string[] {
  return text.split('\n').flatMap((source) => {
    let best = fillLines(source, maxWidth, measure);
    if (best.length < 2) return best;
    for (let share = 0.95; share >= 0.5; share -= 0.05) {
      const narrower = fillLines(source, maxWidth * share, measure);
      if (narrower.length > best.length) break;
      best = narrower;
    }
    return best;
  });
}

const LINE_HEIGHT = 1.35;
const font = (size: number) => `600 ${size}px system-ui, -apple-system, "Segoe UI", "Noto Sans TC", sans-serif`;

/** 把一段字幕畫在畫面上。字太多放不下時會縮小。 */
export function drawSubtitle(context: Context2D, width: number, height: number, text: string, { look, scale, place, inset }: SubtitleStyle): void {
  // 不取整數：不同解析度的換行位置才會一樣。
  let size = Math.max(8, (Math.min(width, height) * scale) / 100);
  const measure = (part: string) => context.measureText(part).width;
  context.save();
  context.font = font(size);
  let lines = wrapText(text, width * 0.9, measure);
  while (size > 8 && lines.length * size * LINE_HEIGHT > height * 0.6) {
    size = Math.max(8, size * 0.9);
    context.font = font(size);
    lines = wrapText(text, width * 0.9, measure);
  }
  const step = size * LINE_HEIGHT;
  const block = lines.length * step;
  const edge = Math.min((height * inset) / 100, Math.max(0, height - block));
  const top = place === 'top' ? edge : height - edge - block;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.lineJoin = 'round';
  context.lineWidth = size * 0.18;
  if (look === 'box') {
    context.fillStyle = 'rgba(0, 0, 0, 0.72)';
    lines.forEach((line, index) => {
      const lineWidth = measure(line) + size * 0.7;
      context.fillRect((width - lineWidth) / 2, top + index * step, lineWidth, step);
    });
  } else {
    context.strokeStyle = '#000000';
    lines.forEach((line, index) => context.strokeText(line, width / 2, top + (index + 0.5) * step));
  }
  context.fillStyle = look === 'yellow' ? '#ffe14d' : '#ffffff';
  lines.forEach((line, index) => context.fillText(line, width / 2, top + (index + 0.5) * step));
  context.restore();
}

/** 同一句只畫一次，之後重複蓋上去。 */
export function subtitlePainter({ cues, style }: Subtitles, width: number, height: number): (context: Context2D, timeSec: number) => void {
  const layer = new OffscreenCanvas(width, height).getContext('2d')!;
  let drawn = '';
  return (context, timeSec) => {
    const text = textAt(cues, timeSec);
    if (!text) return;
    if (text !== drawn) {
      layer.clearRect(0, 0, width, height);
      drawSubtitle(layer, width, height, text, style);
      drawn = text;
    }
    context.drawImage(layer.canvas, 0, 0);
  };
}
