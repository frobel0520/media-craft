import type { SoundSides } from './audio-sides';
import type { DenoiseLevel } from './denoise';
import type { Space } from './space';
import type { Voice } from './voice';

/** 加在影片上的配樂。 */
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
}

/** 輸出影片要有的聲音。 */
export interface VideoSound {
  /** 影片原本聲音的音量，1 是照原樣，超過 1 是調大；0 是不要。 */
  originalVolume: number;
  /** 把原本的聲音調成這個音量（LUFS）；沒有就照 `originalVolume`。 */
  loudness?: number | null;
  /** 去除原本聲音裡一直都在的雜音；沒有就不去除。 */
  denoise?: DenoiseLevel | null;
  /** 原本聲音的左右聲道怎麼安排；沒有就維持原本。 */
  sides?: SoundSides;
  /** 原本的聲音變成誰的聲音；沒有就維持原本。 */
  voice?: Voice;
  /** 原本的聲音加上回音或殘響；沒有就不加。 */
  space?: Space;
  music: VideoMusic | null;
}

/** AAC 與 Opus 編碼器都支援的取樣率。 */
export const MUSIC_RATE = 48_000;
export const FADE_OUT_SEC = 2;
export const MUSIC_MAX_BYTES = 32 * 1024 * 1024;

/** 解碼整首音樂，並換成輸出用的取樣率。 */
export async function decodeMusic(file: File): Promise<AudioBuffer> {
  return new OfflineAudioContext(2, 1, MUSIC_RATE).decodeAudioData(await file.arrayBuffer());
}
