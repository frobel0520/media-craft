import { Timeline } from './cuts';
import { clipLength, computeOutputDimensions, MIN_VIDEO_BPS, normalizeTrimRange, type VideoOutputFormatId } from './video-compress';
import type { TranscodeRequest, VideoRunResult } from './video-runner';

/** 各服務對 1 MB 的算法不同，用較小的 1,000,000 位元組，兩種算法都不會超過。 */
export const MB = 1_000_000;

/** 只用這兩種：更低的位元率，有些系統的 AAC 編碼器做不到。 */
const AUDIO_BPS = { normal: 128_000, low: 96_000 };
/** 影片檔除了影像與聲音，還有索引等資料。 */
const PAYLOAD = 0.97;
/** 短邊的像素數，由大到小。 */
const SHORT_SIDES = [2160, 1440, 1080, 900, 720, 540, 480, 360, 240];
const MIN_SHORT_SIDE = 120;
const LOWEST_BPS = 20_000;

/**
 * 每個像素至少要有的位元數；再低就會糊掉，不如縮小畫面。
 * 原檔用得比較少，代表畫面單純（例如螢幕錄影），不必縮那麼多，文字才看得清楚。
 */
function bitsPerPixel({ formatId, source }: SizePlanInput): number {
  const sourceBitsPerPixel = source.bitsPerSecond / (source.width * source.height * 30);
  return Math.min(/vp9|av1/.test(formatId) ? 0.04 : 0.06, sourceBitsPerPixel * 0.7);
}

/** 畫面單純的影片，用得比一般的最低位元率還少。 */
const lowestVideoBps = (sourceBitsPerSecond: number) => Math.min(MIN_VIDEO_BPS, sourceBitsPerSecond / 2);

export interface SizePlan {
  videoBitsPerSecond: number;
  audioBitsPerSecond: number;
  width: number;
  height: number;
}

export interface SizePlanInput {
  targetBytes: number;
  /** 輸出的長度，已經算進剪輯與變速。 */
  seconds: number;
  /** 原始尺寸縮到解析度上限、轉好方向之後的大小。 */
  width: number;
  height: number;
  /** 0 是維持原影格率。 */
  fps: number;
  hasAudio: boolean;
  formatId: VideoOutputFormatId;
  /** 再高也看不出差別的位元率。 */
  maxVideoBitsPerSecond: number;
  source: { bitsPerSecond: number; width: number; height: number };
}

/** 這個長度最少要多大才看得清楚。 */
export function minimumTargetBytes(seconds: number, hasAudio: boolean, sourceBitsPerSecond: number): number {
  return Math.ceil(((lowestVideoBps(sourceBitsPerSecond) + (hasAudio ? AUDIO_BPS.low : 0)) * seconds) / 8 / PAYLOAD);
}

function shrinkTo(width: number, height: number, shortSide: number): Pick<SizePlan, 'width' | 'height'> {
  const scale = Math.min(1, shortSide / Math.min(width, height));
  return computeOutputDimensions(width, height, scale < 1 ? Math.max(2, Math.round((width * scale) / 2) * 2) : 0, 0);
}

/** 由檔案上限換算位元率，再選這個位元率撐得起的最大畫面。 */
export function planForSize(input: SizePlanInput): SizePlan {
  const totalBps = (input.targetBytes * 8 * PAYLOAD) / Math.max(0.2, input.seconds);
  const audioBitsPerSecond = input.hasAudio ? (totalBps > 1_200_000 ? AUDIO_BPS.normal : AUDIO_BPS.low) : 0;
  const videoBitsPerSecond = Math.round(
    Math.max(lowestVideoBps(input.source.bitsPerSecond), Math.min(input.maxVideoBitsPerSecond, totalBps - audioBitsPerSecond)),
  );
  const pixels = videoBitsPerSecond / (input.fps || 30) / bitsPerPixel(input);
  const own = Math.min(input.width, input.height);
  const sizes = [own, ...SHORT_SIDES.filter((side) => side < own)].map((side) => shrinkTo(input.width, input.height, side));
  return {
    videoBitsPerSecond,
    audioBitsPerSecond,
    ...(sizes.find(({ width, height }) => width * height <= pixels) ?? sizes.at(-1)!),
  };
}

/**
 * 依實際輸出的大小調整。瀏覽器的編碼器有最低畫質，畫面複雜時會超過指定的位元率，
 * 再調低也沒有用，這時只能縮小畫面。
 */
export function adjustPlan(plan: SizePlan, targetBytes: number, bytes: number, seconds: number): SizePlan {
  const audioBytes = (plan.audioBitsPerSecond * seconds) / 8;
  const wantedBytes = Math.max(1, targetBytes * PAYLOAD - audioBytes);
  const videoBytes = Math.max(1, bytes - audioBytes);
  // 留 4% 空間，下一次比較容易落在上限內。
  const ratio = Math.min(0.98, (wantedBytes / videoBytes) * 0.96);
  const ignoresBitrate = (videoBytes * 8) / seconds > plan.videoBitsPerSecond * 1.05;
  // 縮小畫面之後編碼器通常就會照位元率走，所以這時位元率只稍微降低。
  const videoBitsPerSecond = Math.max(LOWEST_BPS, Math.round(plan.videoBitsPerSecond * (ignoresBitrate ? Math.max(0.85, ratio) : ratio)));
  if (!ignoresBitrate) return { ...plan, videoBitsPerSecond };
  // 畫面縮小時，檔案縮得比面積慢一些。
  const shortSide = Math.max(MIN_SHORT_SIDE, Math.min(plan.width, plan.height) * ratio ** 0.6);
  return { ...plan, videoBitsPerSecond, ...shrinkTo(plan.width, plan.height, shortSide) };
}

/** 超過這個長度才先試壓片段；短影片直接整部處理比較快。 */
const SAMPLE_FROM_SECONDS = 120;
/** 編碼器每 5 秒放一張完整影格，片段的長度要是它的倍數才估得準。 */
const SAMPLE_SECONDS = 5;
const SAMPLE_POSITIONS = [0.25, 0.75];
const MAX_SAMPLE_ROUNDS = 3;
const MAX_ATTEMPTS = 3;

export type SizeStage = 'sampling' | 'encoding' | 'retrying';

interface TranscodeToSizeRequest {
  request: TranscodeRequest;
  targetBytes: number;
  plan: SizePlan;
  onStage: (stage: SizeStage) => void;
  /** `transcode` 的輸出是片段的幾倍長；倒回來或重複播放時大於 1。 */
  scale?: number;
  transcode: (request: TranscodeRequest) => Promise<VideoRunResult | null>;
}

/**
 * 壓到不超過指定的大小。長影片先試壓幾個短片段來決定畫質，再處理整部；
 * 結果仍然超過時降低畫質重做。都壓不到時回傳最小的一次，`overTarget` 為 true。取消時回傳 null。
 */
export async function transcodeToSize({ request, targetBytes, plan, onStage, scale = 1, transcode }: TranscodeToSizeRequest): Promise<VideoRunResult | null> {
  let cancelled = false;
  const encode = async (current: SizePlan, change: Partial<TranscodeRequest> = {}) => {
    const result = await transcode({
      ...request,
      keepQuality: false,
      maxWidth: current.width,
      videoBitsPerSecond: current.videoBitsPerSecond,
      audioBitsPerSecond: current.audioBitsPerSecond,
      keepAudio: current.audioBitsPerSecond > 0,
      registerAbort: (abort) => request.registerAbort(() => {
        cancelled = true;
        abort();
      }),
      ...change,
    });
    if (!cancelled) return result;
    if (result) URL.revokeObjectURL(result.url);
    return null;
  };

  const trim = normalizeTrimRange(request.trimStartSec, request.trimEndSec, request.durationSec);
  const timeline = new Timeline(request.kept ?? [trim]);
  const clipDurationSec = clipLength(request);
  const seconds = clipDurationSec / request.speed;
  const outputSeconds = seconds * scale;
  let current = plan;

  /** 在幾個位置各壓一小段，回傳平均大小。 */
  const sampleBytes = async (length: number): Promise<number | null> => {
    let bytes = 0;
    for (const position of SAMPLE_POSITIONS) {
      const sourceSec = length * request.speed;
      // 有剪掉中間時，試壓的片段照原本的影片連續取，不跨過接合處；只是估算，不必完全一樣。
      const from = Math.min(timeline.toSource((clipDurationSec - sourceSec) * position), trim.endSec - sourceSec);
      const sample = await encode(current, { trimStartSec: from, trimEndSec: from + sourceSec, kept: undefined, gauge: null, fade: null, soundFade: null, onProgress: () => undefined });
      if (!sample) return null;
      URL.revokeObjectURL(sample.url);
      bytes += sample.byteLength;
    }
    return bytes / SAMPLE_POSITIONS.length;
  };

  if (seconds > SAMPLE_FROM_SECONDS) {
    onStage('sampling');
    for (let round = 0; round < MAX_SAMPLE_ROUNDS; round++) {
      const short = await sampleBytes(SAMPLE_SECONDS);
      if (short === null) return null;
      if ((short / SAMPLE_SECONDS) * seconds <= targetBytes) break;
      // 開頭的影格特別大，靜態畫面會因此高估將近兩倍。多壓一倍長度，用增加的部分推算。
      const long = await sampleBytes(SAMPLE_SECONDS * 2);
      if (long === null) return null;
      const estimate = short + (Math.max(0, long - short) / SAMPLE_SECONDS) * (seconds - SAMPLE_SECONDS);
      if (estimate <= targetBytes) break;
      current = adjustPlan(current, targetBytes, estimate, outputSeconds);
    }
  }

  let smallest: VideoRunResult | null = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    onStage(attempt === 0 ? 'encoding' : 'retrying');
    request.onProgress(0);
    const result = await encode(current);
    if (!result) {
      if (smallest) URL.revokeObjectURL(smallest.url);
      return null;
    }
    if (smallest && smallest.byteLength <= result.byteLength) URL.revokeObjectURL(result.url);
    else {
      if (smallest) URL.revokeObjectURL(smallest.url);
      smallest = result;
    }
    if (result.byteLength <= targetBytes) return result;
    current = adjustPlan(current, targetBytes, result.byteLength, outputSeconds);
  }
  return smallest && { ...smallest, overTarget: true };
}
