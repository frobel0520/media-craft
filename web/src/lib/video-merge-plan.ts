import { computeOutputDimensions, MIN_VIDEO_BPS, VIDEO_OUTPUT_FORMATS } from './video-compress';
import { codecProblem, type VideoInfo } from './video-problem';
import { NO_TRANSITION, planJoins, type Transition } from './video-transition';

export const MERGE_MAX_FILES = 30;
/** 輸出先放在記憶體，太大時瀏覽器會中斷。 */
export const MERGE_MAX_OUTPUT_BYTES = 1.5 * 1024 ** 3;

export const MERGE_FORMATS = VIDEO_OUTPUT_FORMATS.filter(({ id }) => id === 'mp4-h264' || id === 'webm-vp9');

/** `first` 照第一部影片。 */
export const MERGE_SIZES = [
  { id: 'first', width: 0, height: 0, label: '同第一部' },
  { id: '1080p', width: 1920, height: 1080, label: '橫式（1920 × 1080）' },
  { id: '720p', width: 1280, height: 720, label: '橫式（1280 × 720）' },
  { id: 'portrait', width: 1080, height: 1920, label: '直式（1080 × 1920）' },
  { id: 'square', width: 1080, height: 1080, label: '正方形（1080 × 1080）' },
] as const;
export type MergeSize = (typeof MERGE_SIZES)[number]['id'];

/** 每個像素每秒 30 格時給幾個位元。 */
export const MERGE_QUALITIES = [
  { id: 'high', label: '高畫質（接近原檔）', bitsPerPixel: 0.15, audioBps: 192_000 },
  { id: 'medium', label: '一般', bitsPerPixel: 0.08, audioBps: 128_000 },
  { id: 'low', label: '檔案較小', bitsPerPixel: 0.04, audioBps: 96_000 },
] as const;
export type MergeQuality = (typeof MERGE_QUALITIES)[number]['id'];

/** 保留的範圍，以播放器顯示的時間為準。 */
export interface ClipTrim {
  startSec: number;
  endSec: number;
}

/** 剪完至少要留這麼長。 */
export const MIN_CLIP_SEC = 0.2;

export interface MergeClip {
  bytes: number;
  info: VideoInfo;
  /** null 是整部。 */
  trim: ClipTrim | null;
}

export const clipSeconds = ({ info, trim }: Pick<MergeClip, 'info' | 'trim'>): number =>
  (trim ? trim.endSec - trim.startSec : info.durationSec);

/**
 * 把一端設在某個時間。超過另一端時，另一端退回影片的開頭或結尾，
 * 這樣先設哪一端都可以。
 */
export function setTrimEdge({ startSec, endSec }: ClipTrim, edge: 'start' | 'end', atSec: number, durationSec: number, shortestSec = MIN_CLIP_SEC): ClipTrim {
  const span = Math.min(shortestSec, durationSec);
  const round = (value: number) => Number(value.toFixed(2));
  if (edge === 'start') {
    const start = round(Math.min(Math.max(0, atSec), durationSec - span));
    return { startSec: start, endSec: endSec - start < span ? durationSec : endSec };
  }
  const end = round(Math.max(Math.min(durationSec, atSec), span));
  return { startSec: end - startSec < span ? 0 : startSec, endSec: end };
}

export interface MergePlan {
  width: number;
  height: number;
  /** 前後兩部重疊的時間只算一次。 */
  durationSec: number;
  /** 每個轉場實際多長。 */
  joins: number[];
  videoBitsPerSecond: number;
  audioBitsPerSecond: number;
  estimatedBytes: number;
}

/** 決定輸出的尺寸與位元率，並預估檔案大小。 */
export function planMerge(clips: readonly MergeClip[], sizeId: MergeSize, qualityId: MergeQuality, keepAudio: boolean, transition: Transition = NO_TRANSITION): MergePlan {
  const size = MERGE_SIZES.find(({ id }) => id === sizeId)!;
  const quality = MERGE_QUALITIES.find(({ id }) => id === qualityId)!;
  const first = clips[0]?.info;
  const { width, height } = size.width
    ? size
    : computeOutputDimensions(first?.width ?? 0, first?.height ?? 0, 0, 0);
  const { totalSec: durationSec, joins } = planJoins(clips.map(clipSeconds), transition);
  // 原檔位元率本來就低時，再加也不會變清楚，只會讓檔案變大。
  const sourceBps = Math.max(0, ...clips.map(({ bytes, info }) => (info.durationSec > 0 ? (bytes * 8) / info.durationSec : 0)));
  const videoBitsPerSecond = Math.round(Math.max(MIN_VIDEO_BPS, Math.min(width * height * 30 * quality.bitsPerPixel, sourceBps * 1.5)));
  const audioBitsPerSecond = keepAudio && clips.some(({ info }) => info.audioDecodable) ? quality.audioBps : 0;
  return {
    width, height, durationSec, joins, videoBitsPerSecond, audioBitsPerSecond,
    estimatedBytes: Math.round(((videoBitsPerSecond + audioBitsPerSecond) * durationSec) / 8),
  };
}

/** 這部影片不能合併時說明原因；可以合併時回傳 null。讀不到檔案時傳入 null。 */
export function describeMergeProblem(info: VideoInfo | null): string | null {
  if (!info) return '這個瀏覽器讀不到這部影片，可能是不支援的格式（例如 AVI），或檔案已經損毀。';
  if (info.codec === undefined) return '這個檔案沒有影像，不能合併。';
  return info.decodable ? null : codecProblem(info.codec, '不能合併');
}
