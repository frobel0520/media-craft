/** 從檔案讀到的影片資訊；播放器顯示不出畫面時用來找原因。 */
export interface VideoInfo {
  /** null 是認不得的編碼；undefined 是檔案裡沒有影像。 */
  codec?: string | null;
  /** 播放器不行，但轉檔程式解得開。 */
  decodable: boolean;
  hasAudio: boolean;
  /** 有聲音，而且瀏覽器解得開。 */
  audioDecodable: boolean;
  width: number;
  height: number;
  durationSec: number;
}

export interface VideoProblem {
  message: string;
  /** 還能壓縮、轉檔與剪輯；轉 GIF 與擷取畫面要靠播放器，一律不行。 */
  canTranscode: boolean;
}

const CODEC_NAMES: Record<string, string> = { avc: 'H.264', hevc: 'HEVC（H.265）', vp8: 'VP8', vp9: 'VP9', av1: 'AV1', prores: 'ProRes' };

/** 說明瀏覽器不支援這種影像，以及使用者可以怎麼做。`consequence` 例如「不能處理畫面」。 */
export function codecProblem(codec: string | null, consequence: string): string {
  const name = codec && CODEC_NAMES[codec];
  const advice =
    codec === 'hevc'
      ? 'iPhone 常用這種格式。可以改用 iPhone 或 Mac 的 Safari，或在 iPhone「設定 → 相機 → 格式」選「最相容」再拍。'
      : '請換一個瀏覽器試試，或先用其他軟體轉成 H.264。';
  return `${name ? `這部影片的影像是 ${name}，` : '這部影片的影像格式，'}這個瀏覽器不支援，所以${consequence}。${advice}`;
}

/** 說明為什麼不能處理畫面，以及使用者可以怎麼做。讀不到檔案時傳入 null。 */
export function describeVideoProblem(info: VideoInfo | null): VideoProblem {
  if (!info) {
    return { canTranscode: false, message: '這個瀏覽器讀不到這部影片，可能是不支援的格式（例如 AVI），或檔案已經損毀。' };
  }
  if (info.codec === undefined) {
    return { canTranscode: false, message: '這個檔案沒有影像，只能用「取出音訊」。' };
  }
  if (info.decodable) {
    return { canTranscode: true, message: '這個瀏覽器無法預覽這部影片，所以不能轉 GIF 或擷取畫面；壓縮、轉檔與剪輯仍然可以用。' };
  }
  return {
    canTranscode: false,
    message: `${codecProblem(info.codec, '不能處理畫面')}${info.hasAudio ? '聲音仍可以用「取出音訊」取出。' : ''}`,
  };
}
