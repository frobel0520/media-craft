import type { Box, Size } from './crop-box';
import { totalLength, type Span } from './cuts';
import { STREAM_ACCEPT } from './file-accept';

export type VideoOutputFormatId =
  | 'mp4-h264'
  | 'webm-vp9'
  | 'webm-vp8'
  | 'webm-av1'
  | 'mkv-h264'
  | 'mkv-vp9';

/** source：維持原畫質，不刻意縮小。 */
export type CompressionMode = 'source' | 'percent' | 'size' | 'bitrate';
export type VideoRotation = 0 | 90 | 180 | 270;

export interface VideoTransform {
  rotation: VideoRotation;
  flipH: boolean;
  flipV: boolean;
  /** 要留下的範圍，以轉好方向之後的畫面為準；null 是整個畫面。比畫面大時，四周會空出來。 */
  crop: Box | null;
}

export interface VideoOutputFormatSpec {
  id: VideoOutputFormatId;
  label: string;
  shortLabel: string;
  extension: 'mp4' | 'webm' | 'mkv';
  blobMime: string;
  candidates: readonly string[];
}

export const VIDEO_INPUT_ACCEPT =
  `video/mp4,video/webm,video/quicktime,video/ogg,video/x-matroska,video/3gpp,video/x-msvideo,.mp4,.m4v,.webm,.mov,.ogv,.ogg,.mkv,.3gp,.avi,${STREAM_ACCEPT}`;

export const VIDEO_OUTPUT_FORMATS: readonly VideoOutputFormatSpec[] = [
  {
    id: 'mp4-h264',
    label: 'MP4 · H.264（最通用）',
    shortLabel: 'MP4',
    extension: 'mp4',
    blobMime: 'video/mp4',
    candidates: [
      // Level 5.1。寫成 3.0（42E01E）時，WebKit 錄 720p 以上會得到沒有內容的檔案。
      'video/mp4;codecs=avc1.42E033,mp4a.40.2',
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      'video/mp4;codecs=avc1.4d002a,mp4a.40.2',
      'video/mp4;codecs=h264,aac',
      'video/mp4',
    ],
  },
  {
    id: 'webm-vp9',
    label: 'WebM · VP9（檔案較小）',
    shortLabel: 'WebM · VP9',
    extension: 'webm',
    blobMime: 'video/webm',
    candidates: ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp9'],
  },
  {
    id: 'webm-vp8',
    label: 'WebM · VP8（舊裝置也能播）',
    shortLabel: 'WebM · VP8',
    extension: 'webm',
    blobMime: 'video/webm',
    candidates: ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp8', 'video/webm'],
  },
  {
    id: 'webm-av1',
    label: 'WebM · AV1（檔案最小，新裝置才能播）',
    shortLabel: 'WebM · AV1',
    extension: 'webm',
    blobMime: 'video/webm',
    candidates: [
      'video/webm;codecs=av01.0.04M.08,opus',
      'video/webm;codecs=av01,opus',
      'video/webm;codecs=av01',
    ],
  },
  {
    id: 'mkv-h264',
    label: 'MKV · H.264',
    shortLabel: 'MKV · H.264',
    extension: 'mkv',
    blobMime: 'video/x-matroska',
    candidates: [
      'video/x-matroska;codecs=avc1.42E01E,opus',
      'video/x-matroska;codecs=avc1,opus',
      'video/x-matroska;codecs=h264,opus',
    ],
  },
  {
    id: 'mkv-vp9',
    label: 'MKV · VP9',
    shortLabel: 'MKV · VP9',
    extension: 'mkv',
    blobMime: 'video/x-matroska',
    candidates: [
      'video/x-matroska;codecs=vp9,opus',
      'video/x-matroska;codecs=vp8,opus',
      'video/x-matroska',
    ],
  },
];

export const VIDEO_RES_PRESETS = [
  { label: '原解析度', value: 0 },
  { label: '1080p（寬最多 1,920 px）', value: 1920 },
  { label: '720p（寬最多 1,280 px）', value: 1280 },
  { label: '480p（寬最多 854 px）', value: 854 },
  { label: '360p（寬最多 640 px）', value: 640 },
] as const;

export const VIDEO_FPS_PRESETS = [
  { label: '原影格率', value: 0 },
  { label: '30 fps（一般影片）', value: 30 },
  { label: '24 fps（電影常用）', value: 24 },
  { label: '15 fps（檔案小，較不流暢）', value: 15 },
] as const;

export const VIDEO_SPEED_PRESETS = [
  { label: '0.5x（慢動作）', value: 0.5 },
  { label: '0.75x', value: 0.75 },
  { label: '1x（原速）', value: 1 },
  { label: '1.25x', value: 1.25 },
  { label: '1.5x', value: 1.5 },
  { label: '2x（快轉）', value: 2 },
  { label: '4x', value: 4 },
  { label: '8x（縮時）', value: 8 },
  { label: '15x', value: 15 },
  { label: '30x（1 分鐘變 2 秒）', value: 30 },
  { label: '60x（1 小時變 1 分鐘）', value: 60 },
  { label: '120x', value: 120 },
] as const;

/** 比這更快就是縮時：原本的聲音聽不清楚，不保留；放不下的格略過。 */
export const MAX_SOUND_SPEED = 2;

export const BITRATE_PRESETS = [
  { label: '高畫質（6 Mbps）', value: 6_000_000 },
  { label: '標準（3 Mbps）', value: 3_000_000 },
  { label: '檔案較小（1.5 Mbps）', value: 1_500_000 },
  { label: '檔案最小（0.8 Mbps）', value: 800_000 },
] as const;

export const COMPRESSION_PERCENT_PRESETS = [
  { label: '80%（高畫質）', targetPercent: 80 },
  { label: '60%（建議）', targetPercent: 60 },
  { label: '40%（檔案較小）', targetPercent: 40 },
  { label: '20%（檔案最小）', targetPercent: 20 },
] as const;

/** 滑桿停在這個比例大概是什麼結果。 */
export const describePercent = (percent: number): string => (
  percent >= 75 ? '畫質較好' : percent >= 50 ? '建議' : percent >= 30 ? '檔案較小' : '檔案最小，畫質會變差'
);

/** 常見的附件與上傳上限，單位是 MB。 */
export const TARGET_MB_PRESETS = [10, 25, 50, 100] as const;

export const MIN_VIDEO_BPS = 150_000;
export const MAX_VIDEO_BPS = 20_000_000;
/** 維持原畫質時的上限，容得下手機拍的 4K 60 fps。 */
export const MAX_SOURCE_VIDEO_BPS = 80_000_000;
export const MIN_TARGET_PERCENT = 10;
export const MAX_TARGET_PERCENT = 95;
export const MAX_GIF_FRAMES = 300;

export function getVideoFormatSpec(id: VideoOutputFormatId): VideoOutputFormatSpec {
  const found = VIDEO_OUTPUT_FORMATS.find((item) => item.id === id);
  return found ?? VIDEO_OUTPUT_FORMATS[0];
}

export function pickVideoFormatMime(
  id: VideoOutputFormatId,
  isTypeSupported?: (mime: string) => boolean,
): string | null {
  const check =
    isTypeSupported ??
    (typeof MediaRecorder !== 'undefined' ? (mime: string) => MediaRecorder.isTypeSupported(mime) : null);
  if (!check) return null;

  const spec = getVideoFormatSpec(id);
  for (const candidate of spec.candidates) {
    if (check(candidate)) return candidate;
  }
  return null;
}

export function getDefaultSupportedFormat(
  isTypeSupported?: (mime: string) => boolean,
): VideoOutputFormatId {
  for (const spec of VIDEO_OUTPUT_FORMATS) {
    if (pickVideoFormatMime(spec.id, isTypeSupported) !== null) {
      return spec.id;
    }
  }
  return 'webm-vp9';
}

/** WebCodecs 用的編碼名稱，只用來詢問瀏覽器做不做得到；720p 是常見的輸出尺寸。 */
const FAST_CODEC_STRINGS: Record<VideoOutputFormatId, string> = {
  'mp4-h264': 'avc1.64001f',
  'webm-vp9': 'vp09.00.31.08',
  'webm-vp8': 'vp8',
  'webm-av1': 'av01.0.05M.08',
  'mkv-h264': 'avc1.64001f',
  'mkv-vp9': 'vp09.00.31.08',
};

/** 列出這個瀏覽器可以不靠即時錄製、直接編碼的格式。 */
export async function detectFastFormats(): Promise<Set<VideoOutputFormatId>> {
  const formats = new Set<VideoOutputFormatId>();
  if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined') return formats;
  await Promise.all(
    VIDEO_OUTPUT_FORMATS.map(async ({ id }) => {
      const config = { codec: FAST_CODEC_STRINGS[id], width: 1280, height: 720, bitrate: 3_000_000 };
      const support = await VideoEncoder.isConfigSupported(config).catch(() => null);
      if (support?.supported) formats.add(id);
    }),
  );
  return formats;
}

/**
 * 畫面預覽是「先翻轉再旋轉」，轉檔引擎是「先旋轉再水平翻轉」。
 * 換成後者的寫法：水平翻轉會讓旋轉方向相反，垂直翻轉等於水平翻轉再轉 180 度。
 */
export function toRotateThenFlip(rotation: VideoRotation, flipH: boolean, flipV: boolean): { rotate: VideoRotation; flip: boolean } {
  const angle = rotation + (flipV ? 180 : 0);
  const flip = flipH !== flipV;
  return { rotate: ((flip ? 720 - angle : angle) % 360) as VideoRotation, flip };
}

export interface TrimRange {
  startSec: number;
  endSec: number;
  clipDurationSec: number;
}

export function normalizeTrimRange(
  rawStartSec: number,
  rawEndSec: number,
  totalDurationSec: number,
): TrimRange {
  if (!Number.isFinite(totalDurationSec) || totalDurationSec <= 0) {
    return { startSec: 0, endSec: 0, clipDurationSec: 0 };
  }
  const minSpan = Math.min(0.2, totalDurationSec);
  const clampedStart = Number.isFinite(rawStartSec)
    ? Math.max(0, Math.min(rawStartSec, totalDurationSec - minSpan))
    : 0;
  const fallbackEnd = Number.isFinite(rawEndSec) && rawEndSec > 0 ? rawEndSec : totalDurationSec;
  const clampedEnd = Math.max(clampedStart + minSpan, Math.min(fallbackEnd, totalDurationSec));

  return {
    startSec: Number(clampedStart.toFixed(2)),
    endSec: Number(clampedEnd.toFixed(2)),
    clipDurationSec: Number((clampedEnd - clampedStart).toFixed(2)),
  };
}

/** 留下的各段原本加起來多長，不管速度；沒有剪掉中間時就是開始到結束。 */
export function clipLength({ trimStartSec, trimEndSec, durationSec, kept }: {
  trimStartSec: number; trimEndSec: number; durationSec: number; kept?: readonly Span[];
}): number {
  return kept ? totalLength(kept) : normalizeTrimRange(trimStartSec, trimEndSec, durationSec).clipDurationSec;
}

export interface CompressionPlanInput {
  fileSizeBytes: number;
  durationSec: number;
  trimStartSec: number;
  trimEndSec: number;
  kept?: readonly Span[];
  speed: number;
  targetPercent: number;
  keepAudio: boolean;
}

export interface CompressionPlan {
  targetPercent: number;
  reductionPercent: number;
  clipDurationSec: number;
  outputDurationSec: number;
  estimatedBytes: number;
  videoBitsPerSecond: number;
  audioBitsPerSecond: number;
}

export function computeCompressionPlan(input: CompressionPlanInput): CompressionPlan {
  const targetPercent = Math.max(
    MIN_TARGET_PERCENT,
    Math.min(MAX_TARGET_PERCENT, Math.round(input.targetPercent)),
  );
  const reductionPercent = 100 - targetPercent;
  const safeSpeed = Number.isFinite(input.speed) && input.speed > 0 ? input.speed : 1;
  const clipDurationSec = clipLength(input) || Math.max(1, input.durationSec || 1);
  const outputDurationSec = Math.max(0.2, clipDurationSec / safeSpeed);

  const clipFraction =
    input.durationSec > 0 ? Math.min(1, Math.max(0.01, clipDurationSec / input.durationSec)) : 1;
  const clipBaselineBytes = Math.max(1024, input.fileSizeBytes * clipFraction);
  // 縮時會略過大部分的格，不需要原本那麼多資料；相鄰兩格差得比較多，所以每秒的位元最多給到兩倍。
  const skipped = Math.max(1, safeSpeed / MAX_SOUND_SPEED);
  const estimatedBytes = Math.max(1024, Math.round((clipBaselineBytes * (targetPercent / 100)) / skipped));

  const totalBps = (estimatedBytes * 8) / outputDurationSec;
  const audioBitsPerSecond = input.keepAudio
    ? Math.min(128_000, Math.max(48_000, Math.round(totalBps * 0.15)))
    : 0;
  const rawVideoBps = Math.round(totalBps - audioBitsPerSecond);
  const videoBitsPerSecond = Math.max(MIN_VIDEO_BPS, Math.min(MAX_VIDEO_BPS, rawVideoBps));

  return {
    targetPercent,
    reductionPercent,
    clipDurationSec,
    outputDurationSec,
    estimatedBytes,
    videoBitsPerSecond,
    audioBitsPerSecond,
  };
}

/** 每個像素每秒 30 格時夠用的位元數；原檔已經高於這個值，再加位元率也看不出差別。 */
const SOURCE_BITS_PER_PIXEL = 0.15;

/**
 * 維持原畫質：重新編碼一定有損失，低位元率的影片最明顯，所以最多加到原檔的 1.5 倍來補。
 * 實測見 docs/evidence/video-trim-quality-20261222.md。
 * 加快到 2 倍以內時每一格都保留，每秒的格數變多、位元也跟著變多，所以檔案不會等比例縮短。
 * 縮時略過大部分的格，相鄰兩格差得比較多，同樣的畫質需要更多位元，最多加到原檔的 3 倍。
 */
export function computeSourcePlan(
  input: Omit<CompressionPlanInput, 'targetPercent'> & { width: number; height: number; fps: number },
): Pick<CompressionPlan, 'estimatedBytes' | 'videoBitsPerSecond' | 'audioBitsPerSecond'> {
  const clipDurationSec = clipLength(input);
  const sourceBps = input.durationSec > 0 ? (input.fileSizeBytes * 8) / input.durationSec : 0;
  const enoughBps = input.width * input.height * 30 * SOURCE_BITS_PER_PIXEL;
  const speed = input.speed || 1;
  const timelapse = speed > MAX_SOUND_SPEED;
  const targetBps = Math.max(sourceBps, Math.min(sourceBps * (timelapse ? 3 : 1.5), enoughBps));
  const videoBitsPerSecond = Math.round(Math.max(MIN_VIDEO_BPS, Math.min(MAX_SOURCE_VIDEO_BPS, targetBps)));
  const audioBitsPerSecond = input.keepAudio ? 192_000 : 0;
  const extraFrames = timelapse ? 1 : Math.max(1, Math.min(speed, (input.fps || 60) / 30));
  return {
    videoBitsPerSecond,
    audioBitsPerSecond,
    estimatedBytes: Math.round(((videoBitsPerSecond * extraFrames + audioBitsPerSecond) * (clipDurationSec / speed)) / 8),
  };
}

export function computeOutputDimensions(
  sourceWidth: number,
  sourceHeight: number,
  maxWidth: number,
  rotation: VideoRotation,
  crop: Size | null = null,
): { width: number; height: number } {
  // 四周補滿時範圍會變得很大，縮到長邊和原本一樣，例如 1920 × 1080 補成 1080 × 1920。
  const fit = crop ? Math.min(1, Math.max(sourceWidth, sourceHeight) / Math.max(crop.width, crop.height)) : 1;
  const baseW = Math.max(2, Math.round((crop?.width ?? (sourceWidth || 1280)) * fit));
  const baseH = Math.max(2, Math.round((crop?.height ?? (sourceHeight || 720)) * fit));
  const rotated = !crop && (rotation === 90 || rotation === 270);
  let width = rotated ? baseH : baseW;
  let height = rotated ? baseW : baseH;

  if (maxWidth > 0 && width > maxWidth) {
    const scale = maxWidth / width;
    width = Math.max(2, Math.round((width * scale) / 2) * 2);
    height = Math.max(2, Math.round((height * scale) / 2) * 2);
  } else {
    width = Math.max(2, Math.round(width / 2) * 2);
    height = Math.max(2, Math.round(height / 2) * 2);
  }

  return { width, height };
}

/** 依旋轉、翻轉與裁切，把一格畫滿整個畫布。 */
export function drawTransformedFrame(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sourceSize: Size,
  { rotation, flipH, flipV, crop }: VideoTransform,
): void {
  const { width: canvasWidth, height: canvasHeight } = ctx.canvas;
  const rotated = rotation === 90 || rotation === 270;
  const frameWidth = rotated ? sourceSize.height : sourceSize.width;
  const frameHeight = rotated ? sourceSize.width : sourceSize.height;
  const { x, y, width, height } = crop ?? { x: 0, y: 0, width: frameWidth, height: frameHeight };
  const scaleX = canvasWidth / width;
  const scaleY = canvasHeight / height;
  ctx.save();
  ctx.clearRect(0, 0, canvasWidth, canvasHeight);
  // 整個畫面的中心落在畫布的哪裡；沒有裁切時就是畫布中心。
  ctx.translate((frameWidth / 2 - x) * scaleX, (frameHeight / 2 - y) * scaleY);
  if (rotation !== 0) {
    ctx.rotate((rotation * Math.PI) / 180);
  }
  if (flipH || flipV) {
    ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
  }
  const drawW = sourceSize.width * (rotated ? scaleY : scaleX);
  const drawH = sourceSize.height * (rotated ? scaleX : scaleY);
  ctx.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
}

export function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatTimestamp(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00.0';
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
}
