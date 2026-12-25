import { VIDEO_OUTPUT_FORMATS } from './video-compress';

export const SLIDE_MAX_FILES = 100;
export const SLIDE_MAX_BYTES = 500 * 1024 * 1024;
export const SLIDE_MIN_SEC = 0.3;
export const SLIDE_MAX_SEC = 60;
/** 輸出先放在記憶體，太長時瀏覽器會中斷。 */
export const SLIDESHOW_MAX_SEC = 30 * 60;
/** 固定影格率，剪輯軟體與社群平台才不會出問題。 */
export const SLIDE_FPS = 30;

export const SLIDE_FORMATS = VIDEO_OUTPUT_FORMATS.filter(({ id }) => id === 'mp4-h264' || id === 'webm-vp9');

export const SLIDE_SIZES = [
  { id: 'landscape', width: 1920, height: 1080, label: '橫式（1920 × 1080）' },
  { id: 'portrait', width: 1080, height: 1920, label: '直式（1080 × 1920）' },
  { id: 'square', width: 1080, height: 1080, label: '正方形（1080 × 1080）' },
  { id: 'small', width: 1280, height: 720, label: '橫式，檔案較小（1280 × 720）' },
] as const;
export type SlideSize = (typeof SLIDE_SIZES)[number]['id'];

/** 每個像素每秒 30 格時最多給幾個位元；照片不動時用不到這麼多。 */
export const SLIDE_QUALITIES = [
  { id: 'high', label: '高畫質', bitsPerPixel: 0.12, audioBps: 192_000 },
  { id: 'medium', label: '一般', bitsPerPixel: 0.07, audioBps: 128_000 },
  { id: 'low', label: '檔案較小', bitsPerPixel: 0.035, audioBps: 96_000 },
] as const;
export type SlideQuality = (typeof SLIDE_QUALITIES)[number]['id'];

export interface SlideTime {
  startSec: number;
  seconds: number;
  /** 淡入的長度，算在自己的時間裡，所以總長度就是每張的秒數加起來。 */
  fadeSec: number;
  /** 從出現到完全消失，包含下一張淡入時。 */
  visibleSec: number;
}

export function planSlides(seconds: readonly number[], fadeSec: number): { times: SlideTime[]; totalSec: number } {
  const fades = seconds.map((length, index) => (index === 0 ? 0 : Math.min(fadeSec, length / 2)));
  let at = 0;
  const times = seconds.map((length, index) => {
    const startSec = at;
    at += length;
    return { startSec, seconds: length, fadeSec: fades[index]!, visibleSec: length + (fades[index + 1] ?? 0) };
  });
  return { times, totalSec: at };
}

/** 這個時間是哪一張、已經出現多久，以及淡入到幾成（1 是完全顯示）。 */
export function slideAt(times: readonly SlideTime[], timeSec: number): { index: number; elapsedSec: number; shown: number } {
  let index = 0;
  // 秒數加起來可能差一點點，剛好在交界時要算下一張。
  while (index + 1 < times.length && times[index + 1]!.startSec <= timeSec + 1e-6) index++;
  const { startSec, fadeSec } = times[index]!;
  const elapsedSec = Math.max(0, timeSec - startSec);
  return { index, elapsedSec, shown: fadeSec > 0 ? Math.min(1, elapsedSec / fadeSec) : 1 };
}

/** 讓照片剛好放完整首音樂時，每張要停幾秒。 */
export const secondsForMusic = (musicSec: number, count: number) =>
  Math.min(SLIDE_MAX_SEC, Math.max(SLIDE_MIN_SEC, Number((musicSec / count).toFixed(2))));
