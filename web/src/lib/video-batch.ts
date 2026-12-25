import type { AudioFormatId } from './audio-format';
import type { DenoiseLevel } from './denoise';
import {
  computeCompressionPlan, computeSourcePlan, MAX_SOUND_SPEED, type CompressionMode, type VideoOutputFormatId,
} from './video-compress';
import { describeVideoProblem, type VideoInfo } from './video-problem';
import { runExtractAudio, transcodeVideo, type TranscodeRequest, type VideoRunResult } from './video-runner';
import { MB, minimumTargetBytes, planForSize, transcodeToSize, type SizeStage } from './video-target';

/** 套用到每一部的設定。 */
export interface BatchSettings {
  kind: 'video' | 'audio';
  compression: Exclude<CompressionMode, 'bitrate'>;
  targetPercent: number;
  targetMb: number;
  formatId: VideoOutputFormatId;
  /** 0 是維持原解析度。 */
  maxWidth: number;
  /** 0 是維持原影格率。 */
  fps: number;
  speed: number;
  keepAudio: boolean;
  audioFormatId: AudioFormatId;
  audioBitrate: number;
  /** 每部的聲音都調成這個音量（LUFS）；null 是維持原本的音量。 */
  loudness: number | null;
  /** 去除每部聲音裡一直都在的雜音。 */
  denoise: DenoiseLevel | null;
}

/** 會影響結果的設定。改了沒用到的欄位，已經做好的結果仍然有效。 */
export function settingsKey(settings: BatchSettings): string {
  const { kind, compression, targetPercent, targetMb, formatId, maxWidth, fps, speed, keepAudio, audioFormatId, audioBitrate, loudness, denoise } = settings;
  if (kind === 'audio') return JSON.stringify([kind, audioFormatId, audioFormatId !== 'wav' && audioBitrate, loudness, denoise]);
  return JSON.stringify([kind, compression, compression === 'percent' && targetPercent, compression === 'size' && targetMb, formatId, maxWidth, fps, speed, keepAudio, keepAudio && [loudness, denoise]]);
}

const VIDEO_CODECS: Record<VideoOutputFormatId, string> = {
  'mp4-h264': 'avc', 'webm-vp9': 'vp9', 'webm-vp8': 'vp8', 'webm-av1': 'av1', 'mkv-h264': 'avc', 'mkv-vp9': 'vp9',
};

/** 除了檔案大小，畫面已經符合其他要求。MOV 換成 MP4 這種只換容器的，不必重新壓縮。 */
function matchesOutput(info: VideoInfo, { formatId, speed, maxWidth }: BatchSettings): boolean {
  return info.codec === VIDEO_CODECS[formatId] && speed === 1 && (maxWidth === 0 || info.width <= maxWidth);
}

/** 已經在上限內，再壓一次只會變差。 */
const alreadyFits = (file: File, info: VideoInfo, settings: BatchSettings) => (
  settings.compression === 'size' && file.size <= settings.targetMb * MB && settings.fps === 0 && matchesOutput(info, settings)
);

function plan(file: File, info: VideoInfo, settings: BatchSettings) {
  const { durationSec, width, height } = info;
  const { fps, speed, maxWidth, formatId } = settings;
  const hasAudio = settings.keepAudio && info.hasAudio && speed <= MAX_SOUND_SPEED;
  const clip = { trimStartSec: 0, trimEndSec: durationSec };
  const input = { fileSizeBytes: file.size, durationSec, ...clip, speed, keepAudio: hasAudio };
  const source = computeSourcePlan({ ...input, fps, width, height });
  const bitsPerSecond = durationSec > 0 ? (file.size * 8) / durationSec : 0;
  const targetBytes = Math.round(settings.targetMb * MB);
  const outputWidth = maxWidth > 0 ? Math.min(maxWidth, width) : width;
  return {
    hasAudio,
    clip,
    targetBytes,
    minimumBytes: Math.min(minimumTargetBytes(durationSec / speed, hasAudio, bitsPerSecond), file.size / speed),
    rates: settings.compression === 'percent' ? computeCompressionPlan({ ...input, targetPercent: settings.targetPercent }) : source,
    size: () => planForSize({
      targetBytes, seconds: durationSec / speed, width: outputWidth, height: Math.round((height * outputWidth) / width), fps, hasAudio, formatId,
      maxVideoBitsPerSecond: source.videoBitsPerSecond, source: { bitsPerSecond, width, height },
    }),
  };
}

/** 這部影片不能用目前的設定處理的原因；可以處理時是空字串。 */
export function describeBatchProblem(file: File, info: VideoInfo, settings: BatchSettings): string {
  if (settings.kind === 'audio') return info.hasAudio ? '' : '這部影片沒有聲音';
  if (info.codec === undefined || !info.decodable) return describeVideoProblem(info).message;
  if (settings.compression !== 'size' || alreadyFits(file, info, settings)) return '';
  const { targetBytes, minimumBytes } = plan(file, info, settings);
  return targetBytes < minimumBytes ? `這部影片至少要 ${(Math.ceil((minimumBytes / MB) * 10) / 10).toFixed(1)} MB 才看得清楚，請提高檔案大小上限` : '';
}

interface BatchJob {
  fastFormats: ReadonlySet<VideoOutputFormatId>;
  encodeWav: (pcm: ArrayBuffer, sampleRate: number, channels: number) => Promise<ArrayBuffer>;
  onProgress: (percent: number) => void;
  onStage: (stage: SizeStage) => void;
  registerAbort: (abort: () => void) => void;
}

/** `note` 說明和一般結果不同的地方。取消時回傳 null。 */
export type BatchResult = VideoRunResult & { note?: string };

export async function processBatchVideo(file: File, info: VideoInfo, settings: BatchSettings, job: BatchJob): Promise<BatchResult | null> {
  const baseName = file.name.replace(/\.[^/.]+$/, '');
  const { durationSec } = info;
  const { onProgress } = job;
  let cancelled = false;
  const registerAbort = (abort: () => void) => job.registerAbort(() => {
    cancelled = true;
    abort();
  });
  if (settings.kind === 'audio') {
    return runExtractAudio({
      file, baseName, trimStartSec: 0, trimEndSec: durationSec, durationSec,
      formatId: settings.audioFormatId, bitrate: settings.audioBitrate, volume: settings.loudness ?? 'original', denoise: settings.denoise, encodeWav: job.encodeWav, onProgress, registerAbort,
    });
  }

  const { hasAudio, clip, targetBytes, rates, size } = plan(file, info, settings);
  const videoUrl = URL.createObjectURL(file);
  try {
    const request = {
      file, videoUrl, baseName, durationSec, ...clip,
      formatId: settings.formatId, maxWidth: settings.maxWidth, fps: settings.fps, speed: settings.speed,
      keepQuality: settings.compression === 'source',
      videoBitsPerSecond: rates.videoBitsPerSecond, audioBitsPerSecond: rates.audioBitsPerSecond, keepAudio: hasAudio,
      rotation: 0, flipH: false, flipV: false, crop: null, color: null, redactions: [], mark: null, subtitles: null,
      onProgress, registerAbort,
    } satisfies TranscodeRequest;
    const convert = (next: TranscodeRequest) => transcodeVideo(next, job.fastFormats);
    const transcode = async (next: TranscodeRequest) => {
      if ((settings.loudness === null && settings.denoise === null) || !next.keepAudio) return convert(next);
      // 混音的元件較大，用到時才載入。
      const { transcodeWithSound } = await import('./video-sound');
      return transcodeWithSound(next, { originalVolume: 1, loudness: settings.loudness, denoise: settings.denoise, music: null }, convert);
    };
    /** 不重新壓縮，只換成新的檔案，拍攝地點等描述資料才不會留下。沒有比 `limit` 小就不用。 */
    const copyIfSmaller = async (limit: number, note: string): Promise<BatchResult | null> => {
      const copy = await transcode({ ...request, keepQuality: true, maxWidth: 0, fps: 0 });
      if (copy && copy.byteLength <= limit) return { ...copy, note };
      if (copy) URL.revokeObjectURL(copy.url);
      return null;
    };
    const copyable = job.fastFormats.has(settings.formatId) && matchesOutput(info, settings);

    if (settings.compression === 'size') {
      if (copyable && alreadyFits(file, info, settings)) {
        const copy = await copyIfSmaller(targetBytes, `原檔就在 ${settings.targetMb} MB 以內，畫質不變`);
        if (copy || cancelled) return copy;
      }
      const result = await transcodeToSize({ request, targetBytes, plan: size(), onStage: job.onStage, transcode });
      return result && { ...result, ...(result.overTarget && { note: `已經壓到最低，仍超過 ${settings.targetMb} MB` }) };
    }
    const result = await transcode(request);
    if (!result || settings.compression === 'source' || result.byteLength < file.size || !copyable) return result;
    const copy = await copyIfSmaller(result.byteLength, '原檔已經很小，再壓反而變大，所以畫質不變');
    if (copy || cancelled) URL.revokeObjectURL(result.url);
    return copy ?? (cancelled ? null : result);
  } finally {
    URL.revokeObjectURL(videoUrl);
  }
}

/** 還要多久。剛開始時估不準，先不顯示。 */
export function describeRemaining(elapsedMs: number, fraction: number): string {
  if (elapsedMs < 5000 || fraction < 0.03 || fraction >= 1) return '';
  const seconds = (elapsedMs / 1000 / fraction) * (1 - fraction);
  if (seconds < 60) return '，剩不到 1 分鐘';
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `，約剩 ${minutes} 分鐘` : `，約剩 ${Math.floor(minutes / 60)} 小時${minutes % 60 ? ` ${minutes % 60} 分鐘` : ''}`;
}
