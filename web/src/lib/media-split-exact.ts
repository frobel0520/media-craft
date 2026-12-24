import { partName, type SplitPart } from './media-split-plan';
import { computeSourcePlan, getVideoFormatSpec, type VideoOutputFormatId } from './video-compress';
import type { VideoInfo } from './video-problem';
import { transcodeVideo } from './video-runner';

export interface ExactSplitRequest {
  file: File;
  info: VideoInfo;
  /** 檔案裡第一格的時間；`parts` 從這裡算起。 */
  startSec: number;
  parts: readonly SplitPart[];
  formatId: VideoOutputFormatId;
  fastFormats: ReadonlySet<VideoOutputFormatId>;
  onPart: (file: File, index: number) => void;
  onProgress: (percent: number) => void;
  signal: AbortSignal;
}

/** 每一段都重新壓縮，切點準確到選的時間。取消時丟出 AbortError。 */
export async function splitExactly({ file, info, startSec, parts, formatId, fastFormats, onPart, onProgress, signal }: ExactSplitRequest): Promise<void> {
  const { durationSec, width, height, hasAudio: keepAudio } = info;
  const videoUrl = URL.createObjectURL(file);
  const total = parts.at(-1)!.endSec;
  try {
    for (const [index, part] of parts.entries()) {
      signal.throwIfAborted();
      const clip = { durationSec, trimStartSec: index === 0 ? 0 : startSec + part.startSec, trimEndSec: startSec + part.endSec };
      const rates = computeSourcePlan({ fileSizeBytes: file.size, ...clip, speed: 1, keepAudio, fps: 0, width, height });
      let abort = () => {};
      const stop = () => abort();
      signal.addEventListener('abort', stop);
      const result = await transcodeVideo({
        file, videoUrl, baseName: 'part', ...clip, formatId, maxWidth: 0, fps: 0, speed: 1, keepQuality: true, keepAudio,
        videoBitsPerSecond: rates.videoBitsPerSecond, audioBitsPerSecond: rates.audioBitsPerSecond,
        rotation: 0, flipH: false, flipV: false, crop: null, color: null, redactions: [], mark: null, subtitles: null,
        onProgress: (percent) => onProgress(Math.min(99, Math.floor(((part.startSec + ((part.endSec - part.startSec) * percent) / 100) / total) * 100))),
        registerAbort: (next) => { abort = next; },
      }, fastFormats).finally(() => signal.removeEventListener('abort', stop));
      signal.throwIfAborted();
      if (!result) throw new Error('無法處理這一段');
      URL.revokeObjectURL(result.url);
      onPart(new File([result.blob], partName(file.name, index, parts.length, part.title, getVideoFormatSpec(formatId).extension), { type: result.mimeType }), index);
    }
    onProgress(100);
  } finally {
    URL.revokeObjectURL(videoUrl);
  }
}
