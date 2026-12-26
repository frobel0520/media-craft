import { readMkvSubtitles } from './mkv-subtitles';
import { readMp4Subtitles } from './mp4-subtitles';
import { assClock, showClock, srtClock, SUBTITLED_VIDEO_NAMES } from './subtitle-file';

/** 取出影片檔裡的文字字幕（MKV、WebM、MP4、MOV）。 */

export interface EmbeddedCue {
  startSec: number;
  /** 檔案沒有寫結束時間時是 null。 */
  endSec: number | null;
  /** 原本的位元組。編碼寫錯的檔案，之後還能換一種編碼讀。 */
  text: Uint8Array;
  /** ASS：在原本字幕檔裡的順序，以及時間前面的那一欄。 */
  order?: number;
  layer?: string;
  /** VTT：名稱與位置。 */
  id?: string;
  settings?: string;
}
export interface EmbeddedTrack {
  format: 'srt' | 'ass' | 'vtt';
  /** 語言代碼，沒有寫時是空字串。 */
  language: string;
  title: string;
  /** 只在有外語對白時出現的字幕。 */
  forced: boolean;
  /** 給聽障者看的字幕，會寫出聲音。 */
  described: boolean;
  /** ASS 的樣式、VTT 的開頭。 */
  head: Uint8Array;
  cues: EmbeddedCue[];
}
export interface VideoSubtitles {
  tracks: EmbeddedTrack[];
  /** 藍光與 DVD 的字幕是圖片，不能轉成文字。 */
  pictures: number;
  /** 其他讀不懂的字幕。 */
  unknown: number;
  /** 檔案中途斷掉，後面的讀不到。 */
  broken: boolean;
}
export interface ReadOptions { onProgress: (percent: number) => void; signal: AbortSignal }

export async function readVideoSubtitles(file: Blob, options: ReadOptions): Promise<VideoSubtitles> {
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return readMkvSubtitles(file, options);
  if (/^(ftyp|moov|mdat|wide|free|skip|pnot)$/.test(String.fromCharCode(...head.subarray(4, 8)))) return readMp4Subtitles(file, options);
  throw new Error(`只能讀 ${SUBTITLED_VIDEO_NAMES} 裡的字幕`);
}

/** 沒有結束時間、也沒有下一句時，顯示這麼久。 */
const LAST_SEC = 5;
const encoder = new TextEncoder();
const [CR, LF] = [13, 10];

/** 去掉空白的行；字幕檔用空行分開每一句，留著會被切斷。 */
function solidLines(text: Uint8Array): Uint8Array[] {
  const lines: Uint8Array[] = [];
  let from = 0;
  for (let at = 0; at <= text.length; at++) {
    if (at < text.length && text[at] !== CR && text[at] !== LF) continue;
    const line = text.subarray(from, at);
    if (line.some((byte) => byte > 32)) lines.push(line);
    from = at + 1;
  }
  return lines;
}

/** 寫成一般的字幕檔；文字的位元組照抄。 */
export function trackBytes({ format, head, cues }: EmbeddedTrack): Uint8Array<ArrayBuffer> {
  const pieces: Uint8Array[] = [];
  const write = (text: string) => pieces.push(encoder.encode(text));
  const filled = cues.filter(({ text }) => text.length);
  const timed = [...filled].sort((one, other) => one.startSec - other.startSec);
  const ends = new Map(timed.map((cue, at) => [cue, cue.endSec ?? timed.slice(at + 1).find(({ startSec }) => startSec > cue.startSec)?.startSec ?? cue.startSec + LAST_SEC]));

  if (format === 'ass') {
    let end = head.length;
    while (end > 0 && head[end - 1]! <= 32) end--;
    pieces.push(head.subarray(0, end));
    write(new TextDecoder().decode(head).toLowerCase().includes('[events]') ? '\r\n' : '\r\n\r\n[Events]\r\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\r\n');
    for (const cue of [...filled].sort((one, other) => one.order! - other.order!)) {
      write(`Dialogue: ${cue.layer},${assClock(cue.startSec)},${assClock(ends.get(cue)!)},`);
      pieces.push(cue.text);
      write('\r\n');
    }
  } else {
    if (format === 'vtt') {
      const text = solidLines(head).length ? head : encoder.encode('WEBVTT');
      pieces.push(text);
      write('\r\n\r\n');
    }
    let count = 0;
    for (const cue of timed) {
      const lines = solidLines(cue.text);
      if (!lines.length) continue;
      const clock = format === 'vtt' ? showClock : srtClock;
      const name = format === 'srt' ? `${++count}\r\n` : cue.id ? `${cue.id}\r\n` : '';
      write(`${name}${clock(cue.startSec)} --> ${clock(ends.get(cue)!)}${cue.settings ? ` ${cue.settings}` : ''}\r\n`);
      for (const line of lines) {
        pieces.push(line);
        write('\r\n');
      }
      write('\r\n');
    }
  }
  const whole = new Uint8Array(pieces.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const piece of pieces) {
    whole.set(piece, at);
    at += piece.length;
  }
  return whole;
}

let names: Intl.DisplayNames | undefined;
/** 「chi」→「中文」；不認得時是空字串。 */
export function languageName(language: string): string {
  try {
    names ??= new Intl.DisplayNames(['zh-TW'], { type: 'language', style: 'short', fallback: 'none' });
    return languageTag(language) && (names.of(language) ?? '');
  } catch {
    return '';
  }
}
/** 檔名用的代碼，「chi」→「zh」；播放器看到「電影.zh.srt」就知道是哪一種語言。 */
export function languageTag(language: string): string {
  if (/^(|und|mis|mul|zxx)$/i.test(language)) return '';
  try {
    return Intl.getCanonicalLocales(language)[0] ?? '';
  } catch {
    return '';
  }
}

/** 同一部影片每一份字幕的檔名（不含副檔名）；只有一份時和影片同名，播放器會自動載入。 */
export function trackNames(video: string, tracks: readonly EmbeddedTrack[]): string[] {
  const stem = video.replace(/\.[^.]+$/, '') || '字幕';
  if (tracks.length === 1) return [stem];
  const clean = (title: string) => title.replace(/[\\/:*?"<>|.\s\x00-\x1f]+/g, ' ').trim().slice(0, 40);
  const short = tracks.map(({ language, forced }) => [languageTag(language), forced && 'forced'].filter(Boolean).join('.'));
  return tracks.map(({ title }, at) => {
    const alone = short[at] && short.filter((each) => each === short[at]).length === 1;
    return [stem, short[at], !alone && clean(title)].filter(Boolean).join('.');
  });
}
