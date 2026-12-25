import {
  BlobSource,
  BufferTarget,
  canEncodeAudio,
  Conversion,
  ConversionCanceledError,
  CustomVideoEncoder,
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
  registerEncoder,
  VideoSample,
  type VideoCodec,
  WEBM,
  WebMOutputFormat,
} from 'mediabunny';
import { MAX_CHANNELS, splitIntoPackets } from './audio-packets';
import { wholeFrame, type Box, type Size } from './crop-box';
import { Timeline, type Span } from './cuts';
import { computeOutputDimensions, getVideoFormatSpec, MAX_SOUND_SPEED, normalizeTrimRange, toRotateThenFlip, type VideoOutputFormatId } from './video-compress';
import { turnedSize } from './video-crop';
import { chain, cutFrames, cutSound, fadeSound } from './video-cut';
import { fadePainter, type FadePainter } from './video-fade';
import type { VideoInfo } from './video-problem';
import { MAX_FPS, retimedFps, retimeFrames, stretchAudio } from './video-speed';
import { overlayPainter, splitFrame, type OverlayPainter } from './video-overlay';
import { encodeTimelapse, timelapseFps } from './video-timelapse';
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

/** 目前這次轉檔輸出後每秒幾格。 */
let expectedFps = 0;

/**
 * 有些瀏覽器不知道每秒幾格，就不會照目標控制檔案大小，結果可能是好幾倍。轉檔元件沒有開放這個設定，
 * 只會在挑選編碼器時把設定交過來看，所以在這裡補上。這不是真的編碼器，一律回答不支援。
 */
abstract class FrameRateHint extends CustomVideoEncoder {
  static override supports(_codec: VideoCodec, config: VideoEncoderConfig): boolean {
    if (expectedFps > 0) config.framerate ??= expectedFps;
    return false;
  }
}
registerEncoder(FrameRateHint);

export function createFormat(extension: 'mp4' | 'webm' | 'mkv') {
  if (extension === 'mp4') return new Mp4OutputFormat({ fastStart: 'in-memory' });
  return extension === 'webm' ? new WebMOutputFormat() : new MkvOutputFormat();
}

/**
 * 瀏覽器解不開的聲音，例如攝影機的 AC-3。只能照原樣放進輸出檔，不能因為它就放棄整部影片。
 * 輸出格式放不下時，`droppedReason` 會發現。
 */
async function isUnreadable(input: Input): Promise<boolean> {
  const audio = await input.getPrimaryAudioTrack();
  return audio !== null && !(await audio.canDecode());
}

async function audioOptions(
  input: Input,
  extension: 'mp4' | 'webm' | 'mkv',
  bitrate: number,
  change?: (sample: AudioSample) => AudioSample[],
): Promise<ConversionAudioOptions> {
  const preferred = extension === 'mp4' ? 'aac' : 'opus';
  if (!change && (await isUnreadable(input))) return {};
  const canEncode = await canEncodeAudio(preferred, { bitrate });
  // 例如 Linux 沒有 AAC 編碼器：原本就是 AAC 時直接複製，否則改用瀏覽器有的編碼。剪接與變速一定要重新編碼，不能複製。
  if (!canEncode && !change) return {};
  const codec = canEncode ? preferred : 'opus';
  const channels = (await (await input.getPrimaryAudioTrack())?.getNumberOfChannels()) ?? 0;
  return {
    codec,
    quality: new Quality({ bitrate }),
    process: (sample) => (change ? change(sample) : [sample]).flatMap((piece) => {
      const packets = splitIntoPackets(piece, codec);
      if (piece !== sample) piece.close();
      return packets;
    }),
    ...(channels > MAX_CHANNELS && { numberOfChannels: MAX_CHANNELS }),
  };
}

/** 變速：畫面改時間、聲音改長度。`timeline` 的時間從輸出的開頭算起。 */
async function speedOptions(input: Input, req: TranscodeRequest, sourceFps: number, startSec: number, timeline: Timeline) {
  const audio = await input.getPrimaryAudioTrack();
  const audioSec = timeline.toOutput(((await audio?.computeDuration()) ?? 0) - startSec);
  // 維持原畫質時保留每一格，播起來最順。以檔案大小為目標時照原影格率，
  // 不然有些編碼器會依格數多給位元，檔案比目標大。
  const fpsLimit = req.fps || (req.keepQuality ? MAX_FPS : sourceFps);
  return {
    fps: retimedFps(req.speed, sourceFps, fpsLimit),
    retime: retimeFrames(req.speed, sourceFps, fpsLimit),
    stretch: stretchAudio(req.speed, audioSec),
  };
}

const toEven = (length: number) => Math.max(2, Math.round(length / 2) * 2);

/**
 * 重畫每一格：裁切畫面、遮住要打碼的地方，並蓋上文字、商標與字幕，最後淡入淡出。`startSec` 是輸出的開頭在原本影片的時間，`timeline` 從那裡算起。
 *
 * 裁切是把整格畫上去、讓不要的部分落在畫布外面。WebKit 只畫影格的一部分時會忽略範圍，
 * 把整個畫面壓扁塞進來，所以不能交給轉檔元件裁切。
 */
function paintFrames(
  overlays: OverlayPainter | null, fade: FadePainter | null, { width, height }: Size, whole: Box, startSec: number, timeline: Timeline, speed: number,
  retime?: (sample: VideoSample) => VideoSample[],
): (sample: VideoSample) => VideoSample[] {
  const { paint, changes } = overlays ?? { paint: null, changes: [] };
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { alpha: false })!;
  context.imageSmoothingQuality = 'high';
  const outputChanges = [...changes.map((at) => timeline.toOutput(at - startSec) / speed), ...(fade?.changes ?? [])];
  return (sample) => (retime ? retime(sample) : [sample]).flatMap((frame) => {
    const { timestamp, duration } = frame;
    const starts = splitFrame(timestamp, duration, outputChanges);
    const fromSec = timeline.toSource(timestamp * speed) + startSec;
    const shown = { fromSec, toSec: fromSec + duration * speed };
    const painted = starts.map((start, index) => {
      // 沒有文字的時間也一樣重畫，前後的顏色才不會有細微的差別。
      frame.draw(context, whole.x, whole.y, whole.width, whole.height);
      paint?.(context, timeline.toSource(start * speed) + startSec, shown);
      const end = starts[index + 1] ?? timestamp + duration;
      fade?.paint(context, start, end);
      return new VideoSample(canvas, { timestamp: start, duration: end - start });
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
    const upright = { width: await track.getDisplayWidth(), height: await track.getDisplayHeight() };
    const { width, height } = computeOutputDimensions(upright.width, upright.height, req.maxWidth, req.rotation, req.crop);
    const duration = await input.computeDuration();
    const trim = normalizeTrimRange(req.trimStartSec, req.trimEndSec, duration);
    const trimOptions = {
      ...(trim.startSec > 0 ? { start: trim.startSec } : {}),
      ...(trim.endSec < duration - 0.02 ? { end: trim.endSec } : {}),
    };
    let target = new BufferTarget();
    let output = new Output({ format: createFormat(spec.extension), target });
    const shared = {
      input,
      tracks: 'primary',
      trim: trimOptions,
      // 手機影片的描述資料可能含拍攝地點，不帶到輸出檔。
      tags: {},
      showWarnings: false,
    } as const;

    const used = [track, req.keepAudio ? await input.getPrimaryAudioTrack() : null].filter((each) => each !== null);
    const startSec = trim.startSec || Math.max(0, await input.getFirstTimestamp(used));
    const fromStart = ({ startSec: from, endSec }: Span) => ({ startSec: Math.max(0, from - startSec), endSec: endSec - startSec });
    const timeline = new Timeline((req.kept ?? [trim]).map(fromStart));

    // 從頭開始、畫面沒有要改時可以原封不動複製，畫質完全不變。
    // 從中間開始就不行：畫面要從前一個完整影格解起，直接複製會把剪掉的內容留在檔案裡。
    if (req.keepQuality && !req.kept && req.speed === 1 && trim.startSec === 0 && req.maxWidth === 0 && req.fps === 0 && !req.rotation && !req.flipH && !req.flipV && !req.crop && !req.color && !req.redactions.length && !req.mark && !req.subtitles && !req.fade && !(req.keepAudio && req.soundFade)) {
      conversion = await Conversion.init({
        ...shared,
        output,
        copy: { mode: 'forced' },
        video: { codec: CODECS[req.formatId] },
        audio: !req.keepAudio ? { discard: true } : (await isUnreadable(input)) ? {} : { codec: spec.extension === 'mp4' ? 'aac' : 'opus' },
      });
      if (droppedReason(conversion)) {
        conversion = null;
        // 不能複製的只有其中一條時，另一條已經加進輸出檔了，要換一個全新的，不然會重複。
        target = new BufferTarget();
        output = new Output({ format: createFormat(spec.extension), target });
      }
    }
    if (cancelled) return null;

    if (!conversion) {
      // 只降不升：原本就低於設定的影格率時，補重複影格只會浪費位元率。
      const { averagePacketRate } = await track.computePacketStats(120);
      const overlays = overlayPainter(req, upright, { width, height });
      const frame = turnedSize(upright, req.rotation);
      const whole = wholeFrame(frame, req.crop, { width, height });
      const outputSec = timeline.length / req.speed;
      const fade = fadePainter(req.fade, outputSec);
      const paints = overlays !== null || fade !== null || req.crop !== null;
      const video = {
        codec: CODECS[req.formatId],
        quality: new Quality({ bitrate: req.videoBitsPerSecond }),
        ...(req.keyFrameInterval && { keyFrameInterval: req.keyFrameInterval }),
      };
      // 裁切由 `paintFrames` 做；要縮小時先把整格縮好，轉檔元件縮小的品質比較好。
      const size = !req.crop ? { width, height } : whole.width < frame.width ? { width: toEven(whole.width), height: toEven(whole.height) } : null;
      const turn = toRotateThenFlip(req.rotation, req.flipH, req.flipV);

      if (req.speed > MAX_SOUND_SPEED) {
        const fps = timelapseFps(req.speed, averagePacketRate, req.fps);
        expectedFps = fps;
        const process = paints ? paintFrames(overlays, fade, { width, height }, whole, startSec, timeline, req.speed) : undefined;
        await encodeTimelapse({
          track, output, video: { ...video, transform: { ...(size ?? frame), fit: 'fill', ...turn, process } },
          timeline, startSec, speed: req.speed, fps, onProgress: req.onProgress, isCancelled: () => cancelled,
        });
      } else {
        const change = req.speed === 1 ? null : await speedOptions(input, req, averagePacketRate, startSec, timeline);
        const retime = chain(req.kept && cutFrames(timeline), change?.retime);
        const process = paints ? paintFrames(overlays, fade, { width, height }, whole, startSec, timeline, req.speed, retime) : retime;
        const reducesFps = !change && req.fps > 0 && averagePacketRate > req.fps + 0.5;
        const outputFps = change?.fps ?? (reducesFps ? req.fps : averagePacketRate);
        // 維持原畫質的位元率以每秒 30 格計算，格數更多時要跟著多給，每一格的畫質才不會變差。
        expectedFps = req.keepQuality ? Math.min(30, outputFps) : outputFps;
        conversion = await Conversion.init({
          ...shared,
          output,
          video: {
            ...video,
            ...(size && { ...size, fit: 'fill' }),
            ...turn,
            // 直接轉好畫面，不靠播放器解讀旋轉標記。
            allowTransformationMetadata: false,
            forceTranscode: true,
            ...(process && { process }),
            ...(reducesFps && { frameRate: req.fps }),
          },
          audio: req.keepAudio ? await audioOptions(input, spec.extension, req.audioBitsPerSecond, chain(chain(req.kept && cutSound(timeline), change?.stretch), req.soundFade && fadeSound(req.soundFade, outputSec))) : { discard: true },
        });
      }
    }
    if (cancelled) return null;
    if (conversion) {
      const dropped = droppedReason(conversion);
      if (dropped) throw new Error(`無法快速轉檔：${dropped}`);
      conversion.onProgress = (progress) => req.onProgress(Math.min(99, Math.round(progress * 100)));
      await conversion.execute();
    }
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
