import {
  BlobSource,
  BufferTarget,
  canEncodeAudio,
  Conversion,
  ConversionCanceledError,
  type AudioSample,
  type ConversionAudioOptions,
  Input,
  MATROSKA,
  MkvOutputFormat,
  MP4,
  Mp4OutputFormat,
  Output,
  QTFF,
  Quality,
  VideoSample,
  type VideoCodec,
  WEBM,
  WebMOutputFormat,
} from 'mediabunny';
import { MAX_CHANNELS, splitIntoPackets } from './audio-packets';
import { computeOutputDimensions, getVideoFormatSpec, normalizeTrimRange, toRotateThenFlip, type VideoOutputFormatId } from './video-compress';
import type { VideoInfo } from './video-problem';
import { MAX_FPS, retimeFrames, stretchAudio } from './video-speed';
import { overlayPainter, splitFrame, type OverlayPainter } from './video-overlay';
import type { TranscodeRequest, VideoRunResult } from './video-runner';

export const CODECS: Record<VideoOutputFormatId, VideoCodec> = {
  'mp4-h264': 'avc',
  'webm-vp9': 'vp9',
  'webm-vp8': 'vp8',
  'webm-av1': 'av1',
  'mkv-h264': 'avc',
  'mkv-vp9': 'vp9',
};

export const openVideo = (file: File) => new Input({ source: new BlobSource(file), formats: [MP4, QTFF, WEBM, MATROSKA] });

/** 播放器顯示不出畫面時，直接讀檔案找原因；連檔案都讀不懂時丟出錯誤。 */
export async function inspectVideo(file: File): Promise<VideoInfo> {
  const input = openVideo(file);
  try {
    const [video, audio, durationSec] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack(), input.computeDuration()]);
    return {
      codec: video ? await video.getCodec() : undefined,
      decodable: (await video?.canDecode()) ?? false,
      hasAudio: audio !== null,
      audioDecodable: (await audio?.canDecode()) ?? false,
      width: (await video?.getDisplayWidth()) ?? 0,
      height: (await video?.getDisplayHeight()) ?? 0,
      durationSec,
    };
  } finally {
    input.dispose();
  }
}

export function createFormat(extension: 'mp4' | 'webm' | 'mkv') {
  if (extension === 'mp4') return new Mp4OutputFormat({ fastStart: 'in-memory' });
  return extension === 'webm' ? new WebMOutputFormat() : new MkvOutputFormat();
}

async function audioOptions(
  input: Input,
  extension: 'mp4' | 'webm' | 'mkv',
  bitrate: number,
  stretch?: (sample: AudioSample) => AudioSample[],
): Promise<ConversionAudioOptions> {
  const preferred = extension === 'mp4' ? 'aac' : 'opus';
  const canEncode = await canEncodeAudio(preferred, { bitrate });
  // 例如 Linux 沒有 AAC 編碼器：原本就是 AAC 時直接複製，否則改用瀏覽器有的編碼。變速一定要重新編碼，不能複製。
  if (!canEncode && !stretch) return {};
  const codec = canEncode ? preferred : 'opus';
  const channels = (await (await input.getPrimaryAudioTrack())?.getNumberOfChannels()) ?? 0;
  return {
    codec,
    quality: new Quality({ bitrate }),
    process: (sample) => (stretch ? stretch(sample) : [sample]).flatMap((piece) => {
      const packets = splitIntoPackets(piece, codec);
      if (piece !== sample) piece.close();
      return packets;
    }),
    ...(channels > MAX_CHANNELS && { numberOfChannels: MAX_CHANNELS }),
  };
}

/** 變速：畫面改時間、聲音改長度。時間都從輸出的開頭算起。 */
async function speedOptions(input: Input, req: TranscodeRequest, sourceFps: number, trim: { start?: number; end?: number }) {
  const [video, audio] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
  const tracks = [video, req.keepAudio ? audio : null].filter((track) => track !== null);
  const start = trim.start ?? Math.max(0, await input.getFirstTimestamp(tracks));
  const audioEnd = Math.min((await audio?.computeDuration()) ?? 0, trim.end ?? Infinity);
  return {
    // 維持原畫質時保留每一格，播起來最順。以檔案大小為目標時照原影格率，
    // 不然有些編碼器會依格數多給位元，檔案比目標大。
    retime: retimeFrames(req.speed, sourceFps, req.fps || (req.keepQuality ? MAX_FPS : sourceFps)),
    stretch: stretchAudio(req.speed, audioEnd - start),
  };
}

/** 在每一格蓋上文字、商標與字幕。`startSec` 是輸出的開頭在原本影片的時間。 */
function paintFrames(
  { paint, changes }: OverlayPainter, width: number, height: number, startSec: number, speed: number,
  retime?: (sample: VideoSample) => VideoSample[],
): (sample: VideoSample) => VideoSample[] {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { alpha: false })!;
  const outputChanges = changes.map((at) => (at - startSec) / speed);
  return (sample) => (retime ? retime(sample) : [sample]).flatMap((frame) => {
    const { timestamp, duration } = frame;
    const starts = splitFrame(timestamp, duration, outputChanges);
    const painted = starts.map((start, index) => {
      // 沒有文字的時間也一樣重畫，前後的顏色才不會有細微的差別。
      frame.draw(context, 0, 0, width, height);
      paint(context, start * speed + startSec);
      return new VideoSample(canvas, { timestamp: start, duration: (starts[index + 1] ?? timestamp + duration) - start });
    });
    if (frame !== sample) frame.close();
    return painted;
  });
}

/** 有影像或聲音沒辦法照要求處理時，回傳原因。 */
function droppedReason({ isValid, discardedTracks }: Conversion): string | undefined {
  const dropped = discardedTracks.find(({ reason }) => reason !== 'discarded_by_user' && reason !== 'max_track_count_of_type_reached');
  return dropped?.reason ?? (isValid ? undefined : 'invalid');
}

/**
 * 直接解碼與編碼，不必等影片播放完。取消時回傳 null；
 * 這個檔案或瀏覽器做不到時丟出錯誤，由呼叫端改用即時錄製。
 */
export async function runFastTranscode(req: TranscodeRequest): Promise<VideoRunResult | null> {
  const startTime = performance.now();
  const spec = getVideoFormatSpec(req.formatId);
  let cancelled = false;
  let conversion: Conversion | null = null;
  req.registerAbort(() => {
    cancelled = true;
    void conversion?.cancel();
  });

  const input = openVideo(req.file);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('檔案裡沒有影像');
    const { width, height } = computeOutputDimensions(
      await track.getDisplayWidth(),
      await track.getDisplayHeight(),
      req.maxWidth,
      req.rotation,
      req.crop,
    );
    const duration = await input.computeDuration();
    const trim = normalizeTrimRange(req.trimStartSec, req.trimEndSec, duration);
    const trimOptions = {
      ...(trim.startSec > 0 ? { start: trim.startSec } : {}),
      ...(trim.endSec < duration - 0.02 ? { end: trim.endSec } : {}),
    };
    const target = new BufferTarget();
    const shared = {
      input,
      output: new Output({ format: createFormat(spec.extension), target }),
      tracks: 'primary',
      trim: trimOptions,
      // 手機影片的描述資料可能含拍攝地點，不帶到輸出檔。
      tags: {},
      showWarnings: false,
    } as const;

    // 從頭開始、畫面沒有要改時可以原封不動複製，畫質完全不變。
    // 從中間開始就不行：畫面要從前一個完整影格解起，直接複製會把剪掉的內容留在檔案裡。
    if (req.keepQuality && req.speed === 1 && trim.startSec === 0 && req.maxWidth === 0 && req.fps === 0 && !req.rotation && !req.flipH && !req.flipV && !req.crop && !req.mark && !req.subtitles) {
      conversion = await Conversion.init({
        ...shared,
        copy: { mode: 'forced' },
        video: { codec: CODECS[req.formatId] },
        audio: req.keepAudio ? { codec: spec.extension === 'mp4' ? 'aac' : 'opus' } : { discard: true },
      });
      if (droppedReason(conversion)) conversion = null;
    }
    if (cancelled) return null;

    if (!conversion) {
      // 只降不升：原本就低於設定的影格率時，補重複影格只會浪費位元率。
      const { averagePacketRate } = await track.computePacketStats(120);
      const change = req.speed === 1 ? null : await speedOptions(input, req, averagePacketRate, trimOptions);
      const overlays = overlayPainter(req, width, height);
      const process = overlays
        ? paintFrames(overlays, width, height, trim.startSec || Math.max(0, await input.getFirstTimestamp()), req.speed, change?.retime)
        : change?.retime;
      conversion = await Conversion.init({
        ...shared,
        video: {
          codec: CODECS[req.formatId],
          quality: new Quality({ bitrate: req.videoBitsPerSecond }),
          width,
          height,
          fit: 'fill',
          ...toRotateThenFlip(req.rotation, req.flipH, req.flipV),
          ...(req.crop && { crop: { left: req.crop.x, top: req.crop.y, width: req.crop.width, height: req.crop.height } }),
          // 直接轉好畫面，不靠播放器解讀旋轉標記。
          allowTransformationMetadata: false,
          forceTranscode: true,
          ...(req.keyFrameInterval && { keyFrameInterval: req.keyFrameInterval }),
          ...(process && { process }),
          ...(!change && req.fps > 0 && averagePacketRate > req.fps + 0.5 && { frameRate: req.fps }),
        },
        audio: req.keepAudio ? await audioOptions(input, spec.extension, req.audioBitsPerSecond, change?.stretch) : { discard: true },
      });
    }
    if (cancelled) return null;
    const dropped = droppedReason(conversion);
    if (dropped) throw new Error(`無法快速轉檔：${dropped}`);

    conversion.onProgress = (progress) => req.onProgress(Math.min(99, Math.round(progress * 100)));
    await conversion.execute();
    if (cancelled || !target.buffer) return null;
    req.onProgress(100);

    const blob = new Blob([target.buffer], { type: spec.blobMime });
    return {
      blob,
      url: URL.createObjectURL(blob),
      fileName: `${req.baseName}-craft.${spec.extension}`,
      byteLength: blob.size,
      mimeType: spec.blobMime,
      durationMs: Math.max(1, Math.round(performance.now() - startTime)),
      outputWidth: width,
      outputHeight: height,
    };
  } catch (error) {
    if (cancelled || error instanceof ConversionCanceledError) return null;
    throw error;
  } finally {
    input.dispose();
  }
}
