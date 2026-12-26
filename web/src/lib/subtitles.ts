import { plainText, readSubtitles, srtClock } from './subtitle-file';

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

export const SUBTITLE_MAX_BYTES = 2 * 1024 * 1024;
export const CUE_MAX_TEXT = 300;

export const cleanCueText = (text: string) =>
  text.split('\n').map((line) => line.trim()).filter(Boolean).join('\n').slice(0, CUE_MAX_TEXT);

export const sortCues = <T extends Cue>(cues: readonly T[]) => [...cues].sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);

/** 讀字幕檔。`skipped` 是沒有文字或時間不對、沒有加入的句數。 */
export function parseSubtitles(source: string): { cues: Cue[]; skipped: number } {
  const { lines, skipped } = readSubtitles(source) ?? { lines: [], skipped: 0 };
  return { cues: lines.map(({ startSec, endSec, text }) => ({ startSec, endSec, text: cleanCueText(plainText(text)) })), skipped };
}

export const writeSrt = (cues: readonly Cue[]) => cues
  .filter(({ endSec }) => endSec > 0)
  .map(({ startSec, endSec, text }, index) => `${index + 1}\n${srtClock(startSec)} --> ${srtClock(endSec)}\n${text}\n`)
  .join('\n');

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
