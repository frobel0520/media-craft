import type { AudioFormatId } from './audio-format';
import { toStereo } from './audio-join';
import { mergeAudio, readSound } from './audio-merge';
import type { AudioInfo } from './audio-merge-plan';
import { mixMusic } from './audio-mix-plan';
import type { DenoiseLevel } from './denoise';
import { LoudnessMeter } from './loudness';
import { MUSIC_RATE } from './music-track';

/** 一段聲音聽過一遍的結果，都是每 20 毫秒一個值。 */
export interface Heard {
  loudness: number | null;
  powers: ArrayLike<number>;
  peaks: ArrayLike<number>;
}

/** 把錄音聽過一遍，量出音量與什麼時候在說話。取消時回傳 null。 */
export async function hearVoice(file: File, info: AudioInfo, onProgress: (percent: number) => void, signal: AbortSignal): Promise<Heard | null> {
  let meter: LoudnessMeter | null = null;
  for await (const { planes, sampleRate, timestamp } of readSound(file, info)) {
    if (signal.aborted) return null;
    meter ??= new LoudnessMeter(sampleRate);
    meter.push(planes);
    onProgress(Math.min(99, Math.floor((timestamp / info.durationSec) * 100)));
  }
  if (!meter) throw new Error('檔案裡沒有聲音');
  return { loudness: meter.loudness, powers: meter.powers, peaks: meter.peaks };
}

const planesOf = (buffer: AudioBuffer) => Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel));

export function hearMusic(buffer: AudioBuffer): Heard {
  const meter = new LoudnessMeter(buffer.sampleRate);
  meter.push(planesOf(buffer));
  return { loudness: meter.loudness, powers: meter.powers, peaks: meter.peaks };
}

export interface AudioMixRequest {
  voice: { file: File; info: AudioInfo };
  music: { buffer: AudioBuffer; startSec: number; loop: boolean; levels: Float32Array };
  leadSec: number;
  tailSec: number;
  format: AudioFormatId;
  bitrate: number;
  /** 把說話調成這個音量（LUFS）；null 是維持原本的音量。 */
  loudness: number | null;
  denoise: DenoiseLevel | null;
  onProgress: (percent: number) => void;
  registerAbort: (stop: () => void) => void;
}

/** 把音樂疊在說話下面，存成一段聲音。取消時回傳 null。 */
export function mixAudio({ voice, music: { buffer, ...music }, ...rest }: AudioMixRequest): Promise<ArrayBuffer | null> {
  const mixed = { ...music, music: toStereo(planesOf(buffer)), sampleRate: MUSIC_RATE };
  return mergeAudio({
    ...rest, clips: [voice], gapSec: 0, sampleRate: MUSIC_RATE, channels: 2,
    mix: (piece, from) => mixMusic(piece, from, mixed),
  });
}
