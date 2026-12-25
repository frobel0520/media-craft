import { estimateAudioBytes, type AudioFormatId } from './audio-format';
import { MP3_SAMPLE_RATES } from './mp3-frames';

export const AUDIO_MERGE_MAX_FILES = 50;
/** 輸出先放在記憶體，太大時瀏覽器會中斷。 */
export const AUDIO_MERGE_MAX_OUTPUT_BYTES = 1.5 * 1024 ** 3;

export const AUDIO_MERGE_GAPS = [
  { value: 0, label: '直接接上' },
  { value: 0.5, label: '空 0.5 秒' },
  { value: 1, label: '空 1 秒' },
  { value: 2, label: '空 2 秒' },
  { value: 5, label: '空 5 秒' },
] as const;

export interface AudioInfo {
  durationSec: number;
  sampleRate: number;
  channels: number;
}

export interface AudioMergePlan {
  durationSec: number;
  sampleRate: number;
  channels: 1 | 2;
  estimatedBytes: number;
}

/** 全部都是單聲道時輸出單聲道。取樣率都一樣時照原本的，少一次轉換；不一樣就用 48 kHz。 */
export function planAudioMerge(infos: readonly AudioInfo[], gapSec: number, format: AudioFormatId, bitrate: number): AudioMergePlan {
  const durationSec = infos.reduce((sum, info) => sum + info.durationSec, 0) + gapSec * Math.max(0, infos.length - 1);
  const [rate = 48_000, ...others] = new Set(infos.map((info) => info.sampleRate));
  // Opus 固定 48 kHz；AAC 只保證支援 44.1 與 48 kHz；MP3 還有 32 kHz。
  const keepsRate = others.length === 0 && (format === 'wav' || (format === 'mp3' && MP3_SAMPLE_RATES.includes(rate)) || (format === 'm4a' && rate === 44_100));
  const sampleRate = keepsRate ? rate : 48_000;
  const channels = infos.every((info) => info.channels === 1) ? 1 : 2;
  return { durationSec, sampleRate, channels, estimatedBytes: estimateAudioBytes(format, durationSec, bitrate, { sampleRate, channels }) };
}
