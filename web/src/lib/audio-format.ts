import type { AudioClip } from './audio-clip';

export const AUDIO_INPUT_ACCEPT = 'audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac';

export type AudioFormatId = 'wav' | 'm4a' | 'opus';
/** 剪輯單段音訊時，另外可以存成 iPhone 鈴聲。 */
export type ClipFormatId = AudioFormatId | 'm4r';
export type CompressedFormatId = Exclude<ClipFormatId, 'wav'>;

export interface AudioFormat<Id extends ClipFormatId = AudioFormatId> {
  id: Id;
  /** 按鈕與下載連結用的短名稱。 */
  name: string;
  label: string;
  extension: string;
  mimeType: string;
}

export const AUDIO_FORMATS: readonly AudioFormat[] = [
  { id: 'wav', name: 'WAV', label: 'WAV（無損，檔案大）', extension: 'wav', mimeType: 'audio/wav' },
  { id: 'm4a', name: 'M4A', label: 'M4A（檔案小，手機與電腦都能播）', extension: 'm4a', mimeType: 'audio/mp4' },
  { id: 'opus', name: 'Opus', label: 'Opus（檔案最小，舊裝置可能不能播）', extension: 'ogg', mimeType: 'audio/ogg' },
];

/** 內容和 M4A 一樣，iPhone 用副檔名認出它是鈴聲。 */
export const CLIP_FORMATS: ReadonlyArray<AudioFormat<ClipFormatId>> = [
  ...AUDIO_FORMATS,
  { id: 'm4r', name: 'iPhone 鈴聲', label: 'iPhone 鈴聲（M4R，要短於 30 秒）', extension: 'm4r', mimeType: 'audio/mp4' },
];

/** 30 秒以上的鈴聲 iPhone 不收；編碼時頭尾會多出一點點，所以不能剛好 30 秒。 */
export const RINGTONE_MAX_SEC = 29.9;
/** 太長時幫忙留下的長度。 */
export const RINGTONE_KEEP_SEC = 29;

export const AUDIO_BITRATES = [
  { value: 64_000, label: '64 kbps（說話錄音）' },
  { value: 128_000, label: '128 kbps（一般）' },
  { value: 192_000, label: '192 kbps（音樂）' },
] as const;

/** WebCodecs 的編碼名稱。 */
const CODEC_STRINGS: Record<CompressedFormatId, string> = { m4a: 'mp4a.40.2', m4r: 'mp4a.40.2', opus: 'opus' };

/** 實際詢問瀏覽器能輸出哪些格式：同一個瀏覽器在不同作業系統上也會不一樣。 */
export async function findSupportedFormats(): Promise<ReadonlySet<ClipFormatId>> {
  const supported = new Set<ClipFormatId>(['wav']);
  if (typeof AudioEncoder === 'undefined') return supported;
  await Promise.all((Object.keys(CODEC_STRINGS) as CompressedFormatId[]).map(async (id) => {
    try {
      const { supported: ok } = await AudioEncoder.isConfigSupported({
        codec: CODEC_STRINGS[id], sampleRate: 48_000, numberOfChannels: 2, bitrate: 128_000,
      });
      if (ok) supported.add(id);
    } catch {
      // 不認得這個編碼名稱，等同不支援。
    }
  }));
  return supported;
}

/** 輸出前先估計檔案大小，方便選格式與音質。 */
export function estimateAudioBytes(
  format: ClipFormatId, seconds: number, bitrate: number, source: Pick<AudioClip, 'sampleRate' | 'channels'>,
): number {
  return Math.round(format === 'wav' ? 44 + seconds * source.sampleRate * source.channels * 2 : (seconds * bitrate) / 8);
}
