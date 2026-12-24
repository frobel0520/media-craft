import { addCut, type Span } from './cuts';

/** 音量以 0.02 秒為一格。 */
const STEP_SEC = 0.02;
/** 完全沒有聲音時的音量；再小也聽不到。 */
const FLOOR_DB = -80;
/** 前後各留一點，才不會切掉字頭字尾，說話也不會擠在一起。 */
const PADDING_SEC = 0.15;
/** 安靜的地方至少要比講話小這麼多；整段都差不多大聲的是音樂或雜音，不剪。 */
const MIN_CONTRAST_DB = 12;

/** 每一格的音量，單位是 dB。 */
export interface Levels {
  db: Float32Array;
  durationSec: number;
}

export interface SilenceOptions {
  /** 安靜超過幾秒才剪。 */
  minSec: number;
  /** 0–1：在最安靜與講話的音量之間，低於哪裡算安靜。 */
  sensitivity: number;
}

/** 停頓最短可以選多少；太短會連換氣都剪掉。 */
export const SILENCE_LENGTHS = [
  { value: 0.5, label: '0.5 秒' },
  { value: 1, label: '1 秒' },
  { value: 2, label: '2 秒' },
  { value: 5, label: '5 秒' },
] as const;

export const SILENCE_SENSITIVITIES = [
  { value: 0.25, label: '幾乎沒有聲音才剪' },
  { value: 0.4, label: '一般' },
  { value: 0.55, label: '有一點聲音也剪' },
] as const;

/** 依序收下聲音，記錄每一格的音量。聲音可以分段給，不必全部放在記憶體。 */
export class LevelMeter {
  private readonly energy: number[] = [];
  private readonly counts: number[] = [];

  /** `planes` 是各聲道，`atSec` 是第一個取樣的時間。取最大聲的聲道，只錄到一邊時才不會被當成小聲。 */
  add(planes: readonly Float32Array[], sampleRate: number, atSec: number): void {
    const frames = planes[0]?.length ?? 0;
    let from = Math.max(0, Math.round(-atSec * sampleRate));
    while (from < frames) {
      const step = Math.floor((atSec + from / sampleRate) / STEP_SEC + 1e-6);
      const to = Math.min(frames, Math.max(from + 1, Math.round(((step + 1) * STEP_SEC - atSec) * sampleRate)));
      let loudest = 0;
      for (const plane of planes) {
        let sum = 0;
        for (let at = from; at < to; at++) sum += plane[at]! * plane[at]!;
        loudest = Math.max(loudest, sum);
      }
      this.energy[step] = (this.energy[step] ?? 0) + loudest;
      this.counts[step] = (this.counts[step] ?? 0) + to - from;
      from = to;
    }
  }

  /** 沒有收到聲音的地方算成安靜，例如聲音比畫面早結束。 */
  finish(durationSec: number): Levels {
    const db = new Float32Array(Math.max(1, Math.ceil(durationSec / STEP_SEC - 1e-6))).fill(FLOOR_DB);
    for (let step = 0; step < db.length; step++) {
      const count = this.counts[step];
      if (count) db[step] = Math.max(FLOOR_DB, 10 * Math.log10(this.energy[step]! / count));
    }
    return { db, durationSec };
  }
}

/** 一次算幾秒，讓畫面有機會更新。 */
const CHUNK_SEC = 60;

export async function measureBuffer(source: AudioBuffer, onProgress?: (percent: number) => void, signal?: AbortSignal): Promise<Levels> {
  const meter = new LevelMeter();
  const planes = Array.from({ length: source.numberOfChannels }, (_, channel) => source.getChannelData(channel));
  const chunk = Math.round(CHUNK_SEC * source.sampleRate);
  for (let from = 0; from < source.length; from += chunk) {
    meter.add(planes.map((plane) => plane.subarray(from, from + chunk)), source.sampleRate, from / source.sampleRate);
    onProgress?.(Math.round((Math.min(source.length, from + chunk) / source.length) * 100));
    await new Promise((resolve) => setTimeout(resolve));
    signal?.throwIfAborted();
  }
  return meter.finish(source.duration);
}

const percentile = (sorted: Float32Array, fraction: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]!;

/**
 * 低於多少算安靜。每段錄音的音量與底噪都不同，所以從這段聲音自己的大小聲來決定。
 * 音量都差不多時回傳 null。
 */
export function silenceThreshold({ db }: Levels, sensitivity: number): number | null {
  const sorted = db.slice().sort();
  // 用最安靜的 2%，停頓很少的錄音也量得到底噪。
  const quiet = percentile(sorted, 0.02);
  const loud = percentile(sorted, 0.95);
  // 底噪很低時用固定的範圍，不然標準會低到連很小的雜音都不算安靜。
  const base = Math.max(quiet, loud - 45);
  return loud - quiet < MIN_CONTRAST_DB || loud <= FLOOR_DB ? null : Math.min(loud - MIN_CONTRAST_DB, base + (loud - base) * sensitivity);
}

/** 找出可以剪掉的安靜段落，前後已經留了一點空間；開頭與結尾的安靜會整段剪掉。 */
export function findSilences(levels: Levels, { minSec, sensitivity }: SilenceOptions): Span[] {
  const threshold = silenceThreshold(levels, sensitivity);
  if (threshold === null) return [];
  const { db, durationSec } = levels;
  const spans: Span[] = [];
  let from = -1;
  for (let step = 0; step <= db.length; step++) {
    if (step < db.length && db[step]! < threshold) {
      if (from < 0) from = step;
      continue;
    }
    if (from >= 0) {
      const start = from * STEP_SEC;
      const end = Math.min(durationSec, step * STEP_SEC);
      // 差一點點是分格造成的誤差。
      if (end - start >= minSec - 1e-6) {
        spans.push({ startSec: from === 0 ? 0 : start + PADDING_SEC, endSec: step >= db.length ? durationSec : end - PADDING_SEC });
      }
    }
    from = -1;
  }
  // 整段都安靜時沒有東西可以留。
  return spans.some(({ startSec, endSec }) => startSec === 0 && endSec === durationSec) ? [] : spans.map(round).filter(({ startSec, endSec }) => endSec > startSec);
}

/** 秒數到毫秒，和畫面上的欄位一致。 */
const round = ({ startSec, endSec }: Span): Span => ({ startSec: Math.round(startSec * 1000) / 1000, endSec: Math.round(endSec * 1000) / 1000 });

/** 只在選取的範圍裡剪。`previous` 是上一次自動找到的，換了標準再找時先還原；使用者自己剪的留著。 */
export function applySilences(cuts: readonly Span[], silences: readonly Span[], selected: Span, previous: readonly Span[]): { cuts: Span[]; added: Span[] } {
  const own = cuts.filter((cut) => !previous.some(({ startSec, endSec }) => startSec === cut.startSec && endSec === cut.endSec));
  const added = silences.flatMap(({ startSec, endSec }) => {
    const span = { startSec: Math.max(startSec, selected.startSec), endSec: Math.min(endSec, selected.endSec) };
    return span.endSec - span.startSec >= 0.1 ? [span] : [];
  });
  return { cuts: added.reduce<Span[]>(addCut, own), added };
}
