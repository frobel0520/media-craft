/** 時間軸上的一段，單位是秒。 */
export interface Span {
  startSec: number;
  endSec: number;
}

/** 比這短的片段看不清楚也聽不清楚，不留。 */
const MIN_SPAN_SEC = 0.05;
/** 前後兩段聲音直接相接會有「啪」一聲，所以接合處兩邊各用 5 毫秒淡出淡入。 */
const JOIN_FADE_SEC = 0.005;
/** 浮點數的誤差；剛好落在接合處時算後面那一段。 */
const EDGE_SEC = 0.000_001;

/** 多剪掉一段；重疊或相連的合併成一段，由小到大排列。 */
export function addCut(cuts: readonly Span[], cut: Span): Span[] {
  const touching = cuts.filter(({ startSec, endSec }) => startSec <= cut.endSec && endSec >= cut.startSec);
  const merged = [...touching, cut];
  return [
    ...cuts.filter((other) => !touching.includes(other)),
    { startSec: Math.min(...merged.map(({ startSec }) => startSec)), endSec: Math.max(...merged.map(({ endSec }) => endSec)) },
  ].sort((a, b) => a.startSec - b.startSec);
}

/** `range` 扣掉 `cuts` 之後留下的各段；全部剪掉時是空的。 */
export function keptSpans({ startSec, endSec }: Span, cuts: readonly Span[]): Span[] {
  const inside = cuts.filter((cut) => cut.startSec < endSec && cut.endSec > startSec);
  if (inside.length === 0) return [{ startSec, endSec }];
  const spans: Span[] = [];
  let from = startSec;
  for (const cut of [...inside, { startSec: endSec, endSec }]) {
    if (cut.startSec - from >= MIN_SPAN_SEC) spans.push({ startSec: from, endSec: cut.startSec });
    from = Math.max(from, cut.endSec);
  }
  return spans;
}

/** 把留下的各段接起來之後的時間軸，用來換算原本與輸出的時間（變速前）。 */
export class Timeline {
  /** 輸出多長。 */
  readonly length: number;
  /** `at` 是這一段在輸出裡從幾秒開始。 */
  readonly pieces: ReadonlyArray<Span & { at: number }>;

  constructor(spans: readonly Span[]) {
    let at = 0;
    this.pieces = spans.map((span) => {
      const piece = { ...span, at };
      at += span.endSec - span.startSec;
      return piece;
    });
    this.length = at;
  }

  /** 原本的時間在輸出的幾秒；落在剪掉的部分時，回傳接合處。 */
  toOutput(sourceSec: number): number {
    const piece = this.pieces.filter(({ startSec }) => startSec <= sourceSec).at(-1);
    return piece ? piece.at + Math.min(sourceSec, piece.endSec) - piece.startSec : 0;
  }

  /** 輸出的時間在原本的幾秒。 */
  toSource(outputSec: number): number {
    const piece = this.pieces.filter(({ at }) => at <= outputSec + EDGE_SEC).at(-1) ?? this.pieces[0];
    return piece ? piece.startSec + Math.max(0, outputSec - piece.at) : 0;
  }
}

/** 留下的一段聲音，單位是取樣；`at` 是它在輸出裡從第幾個取樣開始。 */
export interface SampleSpan {
  first: number;
  last: number;
  at: number;
  /** 前面、後面有沒有接著另一段。 */
  joined: readonly [before: boolean, after: boolean];
}

export function toSampleSpans(spans: readonly Span[], sampleRate: number, length = Infinity): SampleSpan[] {
  let at = 0;
  return spans.map(({ startSec, endSec }, index) => {
    const first = Math.round(startSec * sampleRate);
    const last = Math.max(first, Math.min(length, Math.round(endSec * sampleRate)));
    const span = { first, last, at, joined: [index > 0, index < spans.length - 1] as const };
    at += last - first;
    return span;
  });
}

/** 接合處的音量，`sample` 是原本的第幾個取樣。 */
export function joinGain({ first, last, joined: [before, after] }: SampleSpan, sample: number, sampleRate: number): number {
  const fade = JOIN_FADE_SEC * sampleRate;
  return Math.min(1, before ? (sample - first) / fade : 1, after ? (last - 1 - sample) / fade : 1);
}
