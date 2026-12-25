import type { AudioClip } from './audio-clip';

export const AUDIO_INPUT_ACCEPT = 'audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac';

export type AudioFormatId = 'mp3' | 'm4a' | 'opus' | 'wav';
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
  { id: 'mp3', name: 'MP3', label: 'MP3（幾乎所有裝置都能播）', extension: 'mp3', mimeType: 'audio/mpeg' },
  { id: 'm4a', name: 'M4A', label: 'M4A（同樣大小，音質比 MP3 好）', extension: 'm4a', mimeType: 'audio/mp4' },
  { id: 'opus', name: 'Opus', label: 'Opus（檔案最小，舊裝置可能不能播）', extension: 'ogg', mimeType: 'audio/ogg' },
  { id: 'wav', name: 'WAV', label: 'WAV（無損，檔案大）', extension: 'wav', mimeType: 'audio/wav' },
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
  { value: 320_000, label: '320 kbps（最高，檔案大）' },
] as const;

/** 音質由原本的檔案決定。 */
export const AUTO_BITRATE = 0;

/** 有些瀏覽器的 AAC 編碼器最高只到 192 kbps，所以更高的只有 MP3 能選。 */
export const audioBitrates = (format: ClipFormatId) => AUDIO_BITRATES.filter(({ value }) => format === 'mp3' || value <= 192_000);
/** 換格式後，原本的音質不能選時改用最接近的。 */
export const fitBitrate = (format: ClipFormatId, bitrate: number): number => Math.min(bitrate, audioBitrates(format).at(-1)!.value);

/** 平均每秒超過這個大小，就當成沒有壓縮過或無損壓縮。 */
const LOSSLESS_BITRATE = 400_000;

/** 檔案的平均位元率；還有封面與標題，會比聲音實際的高一點。 */
const averageBitrate = (bytes: number, seconds: number) => (seconds > 0 ? (bytes * 8) / seconds : 0);
const isLossless = (name: string, bytes: number, seconds: number) => /\.(wav|flac|aiff?)$/i.test(name) || averageBitrate(bytes, seconds) > LOSSLESS_BITRATE;
const isMp3 = (name: string) => /\.mp3$/i.test(name);

/** 不低於原檔的那一級音質；無損的原檔用 192 kbps。 */
export function suggestBitrate(format: ClipFormatId, name: string, bytes: number, seconds: number): number {
  if (isLossless(name, bytes, seconds)) return 192_000;
  // 一樣好聽時，MP3 要比 AAC、Opus 這些較新的格式大一半左右。
  const wanted = averageBitrate(bytes, seconds) * 0.9 * (format === 'mp3' && !isMp3(name) ? 1.5 : 1);
  const choices = audioBitrates(format);
  return (choices.find(({ value }) => value >= wanted) ?? choices.at(-1)!).value;
}

/**
 * 沒有特別選格式時的預設。原本就是壓縮過的格式時，存成 WAV 不會變好聽，只會大好幾倍：
 * MP3 還是存成 MP3，其他改存 M4A。
 */
export const suggestFormat = (name: string, bytes: number, seconds: number) => (isLossless(name, bytes, seconds) ? 'wav' : isMp3(name) ? 'mp3' : 'm4a');

/** 不靠瀏覽器、自己就能輸出的格式。 */
export const OWN_FORMATS: ReadonlySet<ClipFormatId> = new Set(['mp3', 'wav']);
/** 還沒選格式時用的壓縮格式：同樣大小 M4A 比較好聽，瀏覽器做不到才用 MP3。 */
export const usualFormat = (supported: ReadonlySet<ClipFormatId>) => (supported.has('m4a') ? 'm4a' : 'mp3');

/** WebCodecs 的編碼名稱。 */
const CODEC_STRINGS: Record<Exclude<CompressedFormatId, 'mp3'>, string> = { m4a: 'mp4a.40.2', m4r: 'mp4a.40.2', opus: 'opus' };

/** 實際詢問瀏覽器能輸出哪些格式：同一個瀏覽器在不同作業系統上也會不一樣。 */
export async function findSupportedFormats(): Promise<ReadonlySet<ClipFormatId>> {
  const supported = new Set(OWN_FORMATS);
  if (typeof AudioEncoder === 'undefined') return supported;
  await Promise.all((Object.keys(CODEC_STRINGS) as Array<keyof typeof CODEC_STRINGS>).map(async (id) => {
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
