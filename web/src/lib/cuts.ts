/** 時間軸上的一段，單位是秒。 */
export interface Span {
  startSec: number;
  endSec: number;
}

/** 播放速度不一樣的一段；沒寫就是原速。 */
export interface PacedSpan extends Span {
  speed?: number;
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

/** 各段原本加起來多長，不管速度。 */
export const totalLength = (spans: readonly Span[]): number => spans.reduce((sum, { startSec, endSec }) => sum + endSec - startSec, 0);

/** 把留下的各段接起來之後的時間軸，用來換算原本與輸出的時間（整部一起變速之前）。 */
export class Timeline {
  /** 輸出多長。 */
  readonly length: number;
  /** `at` 是這一段在輸出裡從幾秒開始。 */
  readonly pieces: ReadonlyArray<Span & { at: number; speed: number }>;

  constructor(spans: readonly PacedSpan[]) {
    let at = 0;
    this.pieces = spans.map(({ startSec, endSec, speed = 1 }) => {
      const piece = { startSec, endSec, speed, at };
      at += (endSec - startSec) / speed;
      return piece;
    });
    this.length = at;
  }

  /** 有沒有哪一段的速度不一樣。 */
  get isPaced(): boolean {
    return this.pieces.some(({ speed }) => speed !== 1);
  }

  private pieceAt(outputSec: number) {
    return this.pieces.filter(({ at }) => at <= outputSec + EDGE_SEC).at(-1) ?? this.pieces[0];
  }

  /** 輸出的這個時間播得多快。 */
  speedAt(outputSec: number): number {
    return this.pieceAt(outputSec)?.speed ?? 1;
  }

  /** 原本的時間在輸出的幾秒；落在剪掉的部分時，回傳接合處。 */
  toOutput(sourceSec: number): number {
    const piece = this.pieces.filter(({ startSec }) => startSec <= sourceSec).at(-1);
    return piece ? piece.at + (Math.min(sourceSec, piece.endSec) - piece.startSec) / piece.speed : 0;
  }

  /** 輸出的時間在原本的幾秒。 */
  toSource(outputSec: number): number {
    const piece = this.pieceAt(outputSec);
    return piece ? piece.startSec + Math.max(0, outputSec - piece.at) * piece.speed : 0;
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

/** 一段照自己的速度播，其他照 `restSpeed`。重疊的地方用後面加的那一段。 */
export function paceSpans(spans: readonly Span[], parts: readonly Required<PacedSpan>[], restSpeed: number): Required<PacedSpan>[] {
  return spans.flatMap(({ startSec, endSec }) => {
    const edges = [startSec, endSec, ...parts.flatMap((part) => [part.startSec, part.endSec])]
      .filter((edge) => edge >= startSec && edge <= endSec).sort((a, b) => a - b);
    const paced: Required<PacedSpan>[] = [];
    edges.slice(1).forEach((to, index) => {
      const from = edges[index]!;
      if (to - from < EDGE_SEC) return;
      const speed = parts.filter((part) => part.startSec <= from && part.endSec >= to).at(-1)?.speed ?? restSpeed;
      const last = paced.at(-1);
      if (last && last.speed === speed) last.endSec = to;
      else paced.push({ startSec: from, endSec: to, speed });
    });
    return paced;
  });
}

/**
 * 變速拆成兩步：先照原速把留下的各段接起來，再把接好的時間換成變速後的時間。
 * 聲音要這樣做，前後相連的地方換速度才不會斷掉。
 */
export function splitPace({ pieces }: Timeline): { cuts: Timeline; pace: Timeline } {
  const joined: Span[] = [];
  let at = 0;
  const pace = pieces.map(({ startSec, endSec, speed }) => {
    const last = joined.at(-1);
    if (last && Math.abs(last.endSec - startSec) < EDGE_SEC) last.endSec = endSec;
    else joined.push({ startSec, endSec });
    const from = at;
    at += endSec - startSec;
    return { startSec: from, endSec: at, speed };
  });
  return { cuts: new Timeline(joined), pace: new Timeline(pace) };
}
