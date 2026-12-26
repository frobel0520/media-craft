import { Fft } from './fft';

/** 固定影格率，社群平台才不會退件。 */
export const AUDIO_VIDEO_FPS = 30;
export const AUDIO_VIDEO_MAX_BYTES = 500 * 1024 * 1024;
export const AUDIO_VIDEO_MAX_SEC = 3 * 60 * 60;
/** 長條要一格一格畫，太長會做很久。 */
export const BARS_MAX_SEC = 30 * 60;
/** 畫面不動時只壓縮這麼多格，再一直重複。 */
export const LOOP_FRAMES = 300;

export const BAR_COUNT = 48;
const WINDOW = 2048;
const LOWEST_HZ = 50;
const HIGHEST_HZ = 10_000;
/** 比最大聲的地方小這麼多就看不到。 */
const RANGE_DB = 45;
/** 高音的能量本來就比較小，每高八度補這麼多。 */
const TILT_DB = 3;
/** 長條落下來的速度，每格剩下的比例。 */
const FALL = 0.88;

/** 每一格影片、每一條的高度，0 到 255。 */
export interface Bars {
  /** 依影格排列，每格 `BAR_COUNT` 個。 */
  levels: Uint8Array;
  frames: number;
}

/** 依序放進整段聲音，算出每一格影片的長條高度。 */
export class BarMeter {
  private readonly fft = new Fft(WINDOW);
  private readonly shape = Float64Array.from({ length: WINDOW }, (_, at) => 0.5 - 0.5 * Math.cos((2 * Math.PI * at) / WINDOW));
  private readonly edges: number[];
  private readonly tilt: number[];
  private readonly found: Float32Array[] = [];
  /** 還會用到的聲音；`first` 是第一個取樣在整段裡的位置。 */
  private waiting = new Float32Array(0);
  private first = -WINDOW / 2;

  constructor(private readonly sampleRate: number) {
    const top = Math.min(HIGHEST_HZ, sampleRate * 0.45);
    const hz = Array.from({ length: BAR_COUNT + 1 }, (_, at) => LOWEST_HZ * (top / LOWEST_HZ) ** (at / BAR_COUNT));
    this.edges = hz.map((each) => (each * WINDOW) / sampleRate);
    this.tilt = hz.map((each) => TILT_DB * Math.log2(each / LOWEST_HZ));
    this.waiting = new Float32Array(WINDOW / 2);
  }

  push(planes: readonly Float32Array[]): void {
    const { length } = planes[0]!;
    const joined = new Float32Array(this.waiting.length + length);
    joined.set(this.waiting);
    for (const plane of planes) for (let at = 0, to = this.waiting.length; at < length; at++, to++) joined[to]! += plane[at]! / planes.length;
    this.waiting = joined;
    this.measure();
  }

  private measure(): void {
    for (;;) {
      const from = Math.round((this.found.length / AUDIO_VIDEO_FPS) * this.sampleRate) - WINDOW / 2 - this.first;
      if (from + WINDOW > this.waiting.length) {
        const unused = Math.min(from, this.waiting.length);
        if (unused > 0) {
          this.waiting = this.waiting.slice(unused);
          this.first += unused;
        }
        return;
      }
      const re = this.shape.map((weight, at) => weight * this.waiting[from + at]!);
      const im = new Float64Array(WINDOW);
      this.fft.forward(re, im);
      this.found.push(Float32Array.from({ length: BAR_COUNT }, (_, bar) => {
        const power = (bin: number) => re[bin]! ** 2 + im[bin]! ** 2;
        const [low, high] = [this.edges[bar]!, this.edges[bar + 1]!];
        const middle = (low + high) / 2;
        const below = Math.floor(middle);
        // 低音的長條比頻率的刻度還窄，取前後兩格之間的值，旁邊的長條才不會一樣高。
        let most = high - low < 1 ? power(below) + (power(below + 1) - power(below)) * (middle - below) : 0;
        for (let bin = Math.ceil(low); bin < high; bin++) most = Math.max(most, power(bin));
        return 10 * Math.log10(most + 1e-9) + this.tilt[bar]!;
      }));
    }
  }

  /** 最大聲的地方剛好到頂，所以要全部放完才知道高度。 */
  finish(): Bars {
    // 結尾補靜音，最後幾格才算得出來。
    this.push([new Float32Array(WINDOW)]);
    const frames = this.found.length;
    const sorted = Float32Array.from(this.found, (row) => Math.max(...row)).sort();
    const top = Math.max(-20, sorted[Math.floor((frames - 1) * 0.98)] ?? 0);
    const levels = new Uint8Array(frames * BAR_COUNT);
    const shown = new Float32Array(BAR_COUNT);
    this.found.forEach((row, frame) => row.forEach((db, bar) => {
      shown[bar] = Math.max(Math.min(1, Math.max(0, 1 + (db - top) / RANGE_DB)), shown[bar]! * FALL);
      levels[frame * BAR_COUNT + bar] = Math.round(shown[bar]! * 255);
    }));
    return { levels, frames };
  }
}

export interface LoopStep {
  /** 用壓縮好的第幾個封包。 */
  packet: number;
  /** 放在第幾格。 */
  frame: number;
  /** 停留幾格；最後一格可能要多停一下。 */
  hold: number;
}

/**
 * 重複同一段壓縮好的畫面，直到放滿 `frames` 格。
 * `shown` 是每個封包顯示在第幾格，依檔案裡的順序；有些編碼器會前後參考（B 幀），順序和顯示的不同。
 * 最後一次重複只能停在前面都齊全的地方，剩下的時間讓最後一格多停一下。不能重複時回傳 null。
 */
export function planLoop(shown: readonly number[], frames: number): LoopStep[] | null {
  if (shown[0] !== 0) return null;
  const { length } = shown;
  const left = frames % length;
  let last = -1;
  let end = 0;
  shown.forEach((frame, at) => {
    last = Math.max(last, frame);
    if (last === at && at < (left || length)) end = at + 1;
  });
  if (last !== length - 1 || new Set(shown).size !== length) return null;
  const steps: LoopStep[] = [];
  const add = (from: number, count: number, hold: number) => {
    for (let packet = 0; packet < count; packet++) steps.push({ packet, frame: from + shown[packet]!, hold: shown[packet] === count - 1 ? hold : 1 });
  };
  for (let from = 0; from + length <= frames; from += length) add(from, length, 1);
  if (left) add(frames - left, end, left - end + 1);
  return steps;
}

/** 一個可以換行的單位；標點跟著前後的字，才不會落在行首或行尾。 */
const PIECE = /[「『（《〈【〔“‘(]*(?:[\u2e80-\u3000\u3012-\ufeff\uff10-\uff19\uff21-\uffff]|[^\u2e80-\uffff\s]+)[，。、；：？！…—～」』）》〉】〕”’)]*|\s+|\S/gu;

/** 依寬度換行：中文可以在任何字後面換，英文不拆開單字，除非一個字就放不下。 */
export function wrapText(text: string, maxWidth: number, measure: (line: string) => number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.match(PIECE) ?? []) {
      if (!line && !word.trim()) continue;
      if (measure(line + word) <= maxWidth) {
        line += word;
        continue;
      }
      if (line) lines.push(line.trimEnd());
      line = word.trim();
      while (line.length > 1 && measure(line) > maxWidth) {
        let fits = line.length - 1;
        while (fits > 1 && measure(line.slice(0, fits)) > maxWidth) fits--;
        lines.push(line.slice(0, fits));
        line = line.slice(fits);
      }
    }
    if (line.trim()) lines.push(line.trimEnd());
  }
  return lines;
}

/** 背景偏亮時用深色字。 */
export function readableOn(color: string): '#111111' | '#ffffff' {
  const [red, green, blue] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  return red! * 0.299 + green! * 0.587 + blue! * 0.114 > 150 ? '#111111' : '#ffffff';
}

/** 輸出影片時聲音怎麼處理：已經合用的直接複製，音質不變。 */
export function pickSound(source: string, extension: 'mp4' | 'webm', canEncode: (codec: 'aac' | 'opus') => boolean): { copy: boolean; codec: 'aac' | 'opus' | 'mp3' | 'vorbis' } | null {
  if (extension === 'webm') {
    if (source === 'opus' || source === 'vorbis') return { copy: true, codec: source };
    return canEncode('opus') ? { copy: false, codec: 'opus' } : null;
  }
  if (source === 'aac') return { copy: true, codec: 'aac' };
  if (canEncode('aac')) return { copy: false, codec: 'aac' };
  // 沒有 AAC 編碼器（例如 Firefox）：MP3 放進 MP4 也播得出來，不必再壓縮一次。
  if (source === 'mp3') return { copy: true, codec: 'mp3' };
  return canEncode('opus') ? { copy: false, codec: 'opus' } : { copy: false, codec: 'mp3' };
}

export const audioVideoName = (name: string, extension: string) => `${name.replace(/\.[^.]+$/, '') || 'audio'}.${extension}`;
