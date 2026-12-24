/** 加在影片上的配樂與兩種聲音的音量。 */
export interface VideoMusic {
  buffer: AudioBuffer;
  /** 從音樂的第幾秒開始用。 */
  startSec: number;
  /** 比影片短時重複播放。 */
  loop: boolean;
  /** 結尾淡出。 */
  fadeOut: boolean;
  /** 0–1 */
  volume: number;
  /** 影片原本聲音的音量，0–1；0 是只留配樂。 */
  originalVolume: number;
}

/** AAC 與 Opus 編碼器都支援的取樣率。 */
export const MUSIC_RATE = 48_000;
export const FADE_OUT_SEC = 2;
export const MUSIC_ACCEPT = 'audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac';
export const MUSIC_MAX_BYTES = 32 * 1024 * 1024;

/** 解碼整首音樂，並換成輸出用的取樣率。 */
export async function decodeMusic(file: File): Promise<AudioBuffer> {
  return new OfflineAudioContext(2, 1, MUSIC_RATE).decodeAudioData(await file.arrayBuffer());
}
