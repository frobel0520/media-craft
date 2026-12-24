/** 檔案裡可以分開的地方。影片只能從可以獨立播放的完整畫面開始，音訊幾乎每個時間都可以。 */
export interface SplitPoints {
  /** 從檔案開頭算起的秒數，由小到大，第一個是 0。 */
  times: readonly number[];
  /** 每個時間以前的資料量。 */
  bytes: readonly number[];
  durationSec: number;
  totalBytes: number;
}

/** 使用者選的分段處，可以有標題。 */
export interface Chapter {
  sec: number;
  title: string;
}

export interface SplitPart {
  startSec: number;
  endSec: number;
  /** 會放進檔名；沒有標題時是空字串。 */
  title: string;
}

export type SplitRule =
  /** 每段不超過幾秒。 */
  | { by: 'seconds'; seconds: number }
  /** 平均分成幾段。 */
  | { by: 'count'; count: number }
  /** 每段不超過多大。 */
  | { by: 'bytes'; bytes: number }
  /** 從這些時間分開。 */
  | { by: 'cuts'; cuts: readonly Chapter[] };

export const SPLIT_MAX_PARTS = 200;
/** 影片長度常比整數多出一點點，不要因此多切出一段幾乎沒有內容的檔案。 */
const TAIL_SEC = 0.1;
const EPSILON = 1e-6;

/** 小於等於 `value` 的最後一個位置。 */
export function lastAtMost(values: readonly number[], value: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (values[middle]! <= value + EPSILON) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** 可以分開的地方之間最多隔多久。 */
export function widestGap({ times, durationSec }: SplitPoints): number {
  return times.reduce((widest, time, index) => Math.max(widest, (times[index + 1] ?? durationSec) - time), 0);
}

/** 重新壓縮時可以從任何時間分開，不必對齊完整畫面。 */
const exactTimes = (rule: SplitRule, durationSec: number): number[] => {
  if (rule.by === 'cuts') return rule.cuts.map(({ sec }) => sec);
  if (rule.by === 'count') return Array.from({ length: rule.count - 1 }, (_, index) => (durationSec * (index + 1)) / rule.count);
  if (rule.by === 'bytes') throw new Error('依檔案大小分段時不能重新壓縮');
  return Array.from({ length: Math.max(0, Math.ceil((durationSec - TAIL_SEC) / rule.seconds) - 1) }, (_, index) => rule.seconds * (index + 1));
};

const toParts = (starts: readonly number[], durationSec: number): SplitPart[] => {
  const cuts = [...new Set(starts)].filter((start) => start > EPSILON && start < durationSec - EPSILON).sort((a, b) => a - b);
  return [0, ...cuts].map((startSec, index) => ({ startSec, endSec: cuts[index] ?? durationSec, title: '' }));
};

/** 一段一段往後，每段盡量放滿；連最近的分段點都放不下時說明原因。 */
function fill({ times, durationSec }: SplitPoints, fits: (from: number, to: number) => boolean, problem: string): SplitPart[] {
  const starts = [0];
  const end = times.length;
  for (let from = 0; !fits(from, end);) {
    let low = from;
    let high = end - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (fits(from, middle)) low = middle;
      else high = middle - 1;
    }
    if (low === from) throw new Error(problem);
    starts.push(times[low]!);
    if (starts.length > SPLIT_MAX_PARTS) throw new Error(`一次最多切成 ${SPLIT_MAX_PARTS} 段，請讓每段長一點`);
    from = low;
  }
  return toParts(starts, durationSec);
}

/** 照規則決定每一段的範圍。`exact` 是重新壓縮，分段點不必對齊；不能照做時丟出說明。 */
export function planParts(points: SplitPoints, rule: SplitRule, exact = false): SplitPart[] {
  const { times, bytes, durationSec, totalBytes } = points;
  let parts: SplitPart[];
  if (exact) {
    parts = toParts(exactTimes(rule, durationSec), durationSec);
  } else if (rule.by === 'seconds') {
    parts = fill(points, (from, to) => (to < times.length ? times[to]! <= times[from]! + rule.seconds + EPSILON : durationSec - times[from]! <= rule.seconds + TAIL_SEC),
      '這部影片能直接分開的地方隔得比較遠，請讓每段長一點，或把「切點」改成「準確」');
  } else if (rule.by === 'bytes') {
    parts = fill(points, (from, to) => (bytes[to] ?? totalBytes) - bytes[from]! <= rule.bytes, '每段的大小上限太小，請調高');
  } else {
    parts = toParts(exactTimes(rule, durationSec).map((time) => times[lastAtMost(times, time)]!), durationSec);
  }
  if (rule.by === 'cuts') {
    for (const { sec, title } of rule.cuts) {
      const at = exact ? sec : times[lastAtMost(times, sec)]!;
      const part = parts.find(({ startSec }) => Math.abs(startSec - at) < EPSILON);
      if (part) part.title ||= title;
    }
  }
  if (parts.length > SPLIT_MAX_PARTS) throw new Error(`一次最多切成 ${SPLIT_MAX_PARTS} 段，請讓每段長一點`);
  return parts;
}

/** 每行一個時間，後面可以加標題，例如 `1:30 開場`。直接貼影片網站的章節也可以。 */
export function parseChapters(text: string, durationSec: number): Chapter[] {
  const chapters: Chapter[] = [];
  for (const [index, line] of text.split('\n').entries()) {
    if (!line.trim()) continue;
    const found = /^\s*[[(（]?(?:(\d+)[:：])?(\d+)[:：](\d{1,2}(?:\.\d+)?)(?![\d:：.])[\])）]?(.*)$/.exec(line);
    if (!found) throw new Error(`第 ${index + 1} 行看不懂，時間請寫成 1:30 或 1:02:03`);
    const sec = Number(found[1] ?? 0) * 3600 + Number(found[2]) * 60 + Number(found[3]);
    if (sec >= durationSec) throw new Error(`第 ${index + 1} 行的時間超過檔案長度`);
    chapters.push({ sec, title: found[4]!.replace(/^[\s\-–—|]+/, '').trim() });
  }
  return chapters.sort((a, b) => a.sec - b.sec);
}

/** 檔名不能用的字元換成「-」。 */
const safeTitle = (title: string) => title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').slice(0, 60).replace(/[\s.]+$/, '');

/** 流水號補零，檔案才會依順序排列。 */
export function partName(fileName: string, index: number, count: number, title: string, extension: string): string {
  const digits = Math.max(2, String(count).length);
  const name = [`${fileName.replace(/\.[^.]+$/, '') || 'media'}-${String(index + 1).padStart(digits, '0')}`, safeTitle(title)].filter(Boolean).join(' ');
  return `${name}.${extension}`;
}
