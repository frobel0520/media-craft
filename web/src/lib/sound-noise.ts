import { Denoiser, NoiseMeter, type DenoiseLevel, type NoiseProfile } from './denoise';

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

/** 去除雜音。結果會晚幾格出來，時間從這一段的開頭數起。 */
export async function* removeNoise(pieces: AsyncIterable<SoundPiece>, { profile, sampleRate, channels, level }: Noise): AsyncGenerator<SoundPiece> {
  let run: { denoiser: Denoiser; start: number; taken: number; given: number } | null = null;
  const give = (planes: Float32Array[]): SoundPiece[] => {
    if (!run || !planes[0]!.length) return [];
    const timestamp = run.start + run.given / sampleRate;
    run.given += planes[0]!.length;
    return [{ planes, sampleRate, timestamp }];
  };
  for await (const piece of pieces) {
    const same = piece.sampleRate === sampleRate && piece.planes.length === channels;
    if (run && (!same || Math.abs(run.start + run.taken / sampleRate - piece.timestamp) > GAP_SEC)) {
      yield* give(run.denoiser.finish());
      run = null;
    }
    if (!same) {
      yield piece;
      continue;
    }
    run ??= { denoiser: new Denoiser(profile, sampleRate, channels, level), start: piece.timestamp, taken: 0, given: 0 };
    run.taken += piece.planes[0]!.length;
    yield* give(run.denoiser.push(piece.planes));
  }
  if (run) yield* give(run.denoiser.finish());
}
