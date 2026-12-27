import { Denoiser, NoiseMeter, type DenoiseLevel, type NoiseProfile } from './denoise';
import type { SoundFilter } from './sound-filter';

export interface SoundPiece {
  planes: Float32Array[];
  sampleRate: number;
  timestamp: number;
}
export interface Noise {
  profile: NoiseProfile;
  sampleRate: number;
  channels: number;
  level: DenoiseLevel;
}

/** 量出雜音；`stopped` 傳回 true 時不再讀。 */
export async function measureNoise(pieces: AsyncIterable<SoundPiece>, level: DenoiseLevel, stopped: () => boolean): Promise<Noise | null> {
  let found: { meter: NoiseMeter; sampleRate: number; channels: number } | null = null;
  for await (const { planes, sampleRate } of pieces) {
    if (stopped()) return null;
    found ??= { meter: new NoiseMeter(sampleRate, planes.length), sampleRate, channels: planes.length };
    if (found.sampleRate === sampleRate && found.channels === planes.length) found.meter.push(planes);
  }
  return found && { profile: found.meter.profile(), sampleRate: found.sampleRate, channels: found.channels, level };
}

/** 中間空了這麼久（秒）就分開處理，時間才不會跑掉。 */
const GAP_SEC = 0.01;

/**
 * 一段一段處理聲音，時間照原本的。`make` 依取樣率與聲道數準備工具，傳回 null 就不處理。
 * 工具的輸出要和輸入一樣長，可以晚一點才出來。
 */
export async function* filterSound(pieces: AsyncIterable<SoundPiece>, make: (sampleRate: number, channels: number) => SoundFilter | null): AsyncGenerator<SoundPiece> {
  let run: { filter: SoundFilter; sampleRate: number; channels: number; start: number; taken: number; given: number } | null = null;
  const give = (planes: Float32Array[]): SoundPiece[] => {
    if (!run || !planes[0]!.length) return [];
    const { sampleRate } = run;
    const timestamp = run.start + run.given / sampleRate;
    run.given += planes[0]!.length;
    return [{ planes, sampleRate, timestamp }];
  };
  for await (const piece of pieces) {
    const { planes, sampleRate, timestamp } = piece;
    if (run && (run.sampleRate !== sampleRate || run.channels !== planes.length || Math.abs(run.start + run.taken / sampleRate - timestamp) > GAP_SEC)) {
      yield* give(run.filter.finish());
      run = null;
    }
    if (!run) {
      const filter = make(sampleRate, planes.length);
      if (!filter) {
        yield piece;
        continue;
      }
      run = { filter, sampleRate, channels: planes.length, start: timestamp, taken: 0, given: 0 };
    }
    run.taken += planes[0]!.length;
    yield* give(run.filter.push(planes));
  }
  if (run) yield* give(run.filter.finish());
}

/** 去除雜音。和量的時候格式不同的部分維持原樣。 */
export const removeNoise = (pieces: AsyncIterable<SoundPiece>, { profile, sampleRate, channels, level }: Noise): AsyncGenerator<SoundPiece> => (
  filterSound(pieces, (rate, count) => (rate === sampleRate && count === channels ? new Denoiser(profile, sampleRate, channels, level) : null))
);
