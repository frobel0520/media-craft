import {
  AudioSampleSink, AudioSampleSource, BufferTarget, canEncodeAudio, canEncodeVideo, CanvasSink,
  Output, Quality, VideoSampleSink, VideoSampleSource, type Input,
} from 'mediabunny';
import { AudioJoiner, FixedBlocks, type Stereo } from './audio-join';
import { packetFrames } from './audio-packets';
import { packSample, takePlanes } from './audio-sample';
import { LoudnessMeter, scalePlanes, StepLimiter } from './loudness';
import type { ClipTrim } from './video-merge-plan';
import { getVideoFormatSpec, type VideoOutputFormatId } from './video-compress';
import { CODECS, createFormat, openVideo } from './video-fast';
import { MAX_FPS, retimeFrames } from './video-speed';
import type { VideoRunResult } from './video-runner';

export interface MergeRequest {
  /** `trim` 是 null 時用整部。 */
  clips: ReadonlyArray<{ file: File; trim: ClipTrim | null }>;
  formatId: VideoOutputFormatId;
  width: number;
  height: number;
  /** contain：完整放入，周圍留黑邊；cover：填滿，裁掉超出的部分。 */
  fit: 'contain' | 'cover';
  videoBitsPerSecond: number;
  /** 0 是不要聲音。 */
  audioBitsPerSecond: number;
  /** 每部的聲音都調成這個音量（LUFS）；null 是維持原本的音量。 */
  loudness?: number | null;
  onProgress: (percent: number) => void;
  registerAbort: (stop: () => void) => void;
}

const THUMBNAIL_WIDTH = 320;

/** 一次只解碼一部，避免同時開啟太多解碼器。 */
let queue: Promise<unknown> = Promise.resolve();

/** 產生縮圖網址，用完要自行釋放。輪到時已經不需要就回傳 null。 */
export function videoThumbnail(file: File, trim: ClipTrim | null, isWanted: () => boolean): Promise<string | null> {
  const job = queue.then(() => (isWanted() ? drawThumbnail(file, trim) : null));
  queue = job.catch(() => undefined);
  return job;
}

/** 開頭常是全黑，所以取稍後一點的畫面。 */
async function drawThumbnail(file: File, trim: ClipTrim | null): Promise<string> {
  const input = openVideo(file);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('檔案裡沒有影像');
    const [first, last] = await Promise.all([track.getFirstTimestamp(), track.computeDuration()]);
    const start = Math.max(first, trim?.startSec ?? 0);
    const end = Math.min(last, trim?.endSec ?? last);
    const frame = await new CanvasSink(track, { width: THUMBNAIL_WIDTH }).getCanvas(start + Math.max(0, Math.min(1, (end - start) / 10)));
    if (!frame) throw new Error('讀不到畫面');
    const { canvas } = frame;
    const blob = 'convertToBlob' in canvas
      ? await canvas.convertToBlob()
      : await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
    if (!blob) throw new Error('無法產生縮圖');
    return URL.createObjectURL(blob);
  } finally {
    input.dispose();
  }
}

const FILM_CELL_WIDTH = 80;

/** 在畫布上由左到右畫出影片各個時間的畫面，畫一格顯示一格。 */
export async function drawFilmstrip(file: File, canvas: HTMLCanvasElement, durationSec: number, signal: AbortSignal): Promise<void> {
  const scale = window.devicePixelRatio || 1;
  const count = Math.max(4, Math.round(canvas.clientWidth / FILM_CELL_WIDTH));
  const width = Math.max(1, Math.round((canvas.clientWidth * scale) / count));
  const height = Math.max(1, Math.round(canvas.clientHeight * scale));
  canvas.width = width * count;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  const input = openVideo(file);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return;
    const times = Array.from({ length: count }, (_, index) => ((index + 0.5) / count) * durationSec);
    let index = 0;
    for await (const frame of new CanvasSink(track, { width, height, fit: 'cover', poolSize: 1 }).canvasesAtTimestamps(times)) {
      if (signal.aborted) return;
      if (frame) context.drawImage(frame.canvas, index * width, 0);
      index++;
    }
  } finally {
    input.dispose();
  }
}

/** 讀出畫面、聲音與要用的範圍。 */
export async function readClip(input: Input, trim: ClipTrim | null, wantsAudio: boolean) {
  const [video, audio] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
  if (!video) throw new Error('檔案裡沒有影像');
  const sound = wantsAudio && audio && (await audio.canDecode()) ? audio : null;
  const tracks = sound ? [video, sound] : [video];
  const start = Math.max(trim?.startSec ?? 0, await input.getFirstTimestamp(tracks));
  const ends = await Promise.all(tracks.map((track) => track.computeDuration()));
  const { averagePacketRate } = await video.computePacketStats(120);
  const end = Math.max(start + 0.01, Math.min(trim?.endSec ?? Infinity, Math.max(...ends)));
  return { video, sound, start, end, length: end - start, fps: averagePacketRate, fileSeconds: Math.max(...ends) };
}
export type OpenClip = Awaited<ReturnType<typeof readClip>>;

/** 要放大幾倍，聲音才會到 `target`。 */
async function measureGain({ sound, start, end }: OpenClip, target: number, isStopped: () => boolean): Promise<number> {
  if (!sound) return 1;
  let meter: LoudnessMeter | null = null;
  for await (const sample of new AudioSampleSink(sound).samples(start, end)) {
    const { sampleRate } = sample;
    const planes = takePlanes(sample);
    if (isStopped()) break;
    meter ??= new LoudnessMeter(sampleRate);
    meter.push(planes);
  }
  return meter?.gainTo(target) ?? 1;
}

/**
 * 依序解碼每部影片，換成同樣的尺寸與取樣率再接起來。取消時回傳 null。
 * 每部的長度取畫面與聲音中較長的那個：畫面先結束就停在最後一格，聲音先結束就補靜音。
 */
export async function mergeVideos(req: MergeRequest): Promise<VideoRunResult | null> {
  const startTime = performance.now();
  const spec = getVideoFormatSpec(req.formatId);
  const inputs = req.clips.map(({ file }) => openVideo(file));
  let output: Output | null = null;
  let stopped = false;
  let cancelled = false;
  req.registerAbort(() => {
    cancelled = stopped = true;
    void output?.cancel().catch(() => undefined);
  });

  try {
    const clips = await Promise.all(inputs.map((input, index) => readClip(input, req.clips[index]!.trim, req.audioBitsPerSecond > 0)));
    const total = clips.reduce((sum, { length }) => sum + length, 0);
    const averageFps = Math.max(1, clips.reduce((sum, { fps, length }) => sum + Math.min(fps, MAX_FPS) * length, 0) / total);
    const codec = CODECS[req.formatId];
    const quality = new Quality({ bitrate: req.videoBitsPerSecond });
    if (!(await canEncodeVideo(codec, { width: req.width, height: req.height, quality }))) {
      throw new Error('這個瀏覽器無法輸出這個尺寸，請改選較小的尺寸或其他格式');
    }

    // 例如 Linux 沒有 AAC 編碼器，改用 Opus。
    const audioQuality = new Quality({ bitrate: req.audioBitsPerSecond || 128_000 });
    const audioCodec = spec.extension === 'mp4' && (await canEncodeAudio('aac', { quality: audioQuality })) ? 'aac' : 'opus';
    const rates = new Set(await Promise.all(clips.flatMap(({ sound }) => (sound ? [sound.getSampleRate()] : []))));
    // 取樣率都一樣時照原本的，少一次轉換；Opus 固定 48 kHz。
    const sampleRate = audioCodec === 'aac' && rates.size === 1 && rates.has(44_100) ? 44_100 : 48_000;

    const target = new BufferTarget();
    output = new Output({ format: createFormat(spec.extension), target });
    const videoSource = new VideoSampleSource({
      codec, quality, sizeChangeBehavior: req.fit, transform: { width: req.width, height: req.height, alpha: 'discard' },
      // 沒有說明時，有些編碼器一律當每秒 30 格分配位元，60 格的影片就會變成兩倍大。
      onEncoderConfig: (config) => { config.framerate = averageFps; },
    });
    output.addVideoTrack(videoSource);
    const audioSource = rates.size > 0 ? new AudioSampleSource({ codec: audioCodec, quality: audioQuality }) : null;
    if (audioSource) output.addAudioTrack(audioSource);
    if (stopped) return null;
    await output.start();

    const joiner = new AudioJoiner(sampleRate);
    // 每次剛好送一段壓縮的長度，WebKit 才會記對每段的時間。
    const blocks = new FixedBlocks(packetFrames(audioCodec, sampleRate));
    let audioFrame = 0;
    const encodeAudio = async (pieces: Iterable<Stereo>) => {
      for (const piece of pieces) {
        if (stopped) return;
        const sample = packSample(piece, 2, sampleRate, audioFrame);
        audioFrame += piece[0].length;
        try {
          await audioSource!.add(sample);
        } finally {
          sample.close();
        }
      }
    };
    const pack = async (pieces: Iterable<Stereo>) => {
      for (const piece of pieces) await encodeAudio(blocks.push(piece));
    };
    const loudness = req.loudness ?? null;
    const limiter = loudness === null ? null : new StepLimiter(sampleRate);
    const addAudio = async (pieces: Iterable<Stereo>) => {
      if (!limiter) return pack(pieces);
      for (const piece of pieces) await pack(limiter.push(piece));
    };

    let offset = 0;
    for (const clip of clips) {
      const { video, sound, start, end, length, fps } = clip;
      const clipOffset = offset;
      const gain = loudness === null ? 1 : await measureGain(clip, loudness, () => stopped);
      if (cancelled) return null;
      const addFrames = async () => {
        const limitFps = retimeFrames(1, fps, MAX_FPS);
        let isFirst = true;
        for await (const sample of new VideoSampleSink(video).samples(start, end)) {
          try {
            if (stopped) break;
            // 不變速時，留下的就是原本那一格，或是一格都不留。
            if (limitFps(sample).length === 0) continue;
            // 每部的第一格從接合處開始，並且可以直接跳到那裡播放。
            const at = isFirst ? 0 : Math.max(0, sample.timestamp - start);
            sample.setTimestamp(clipOffset + at);
            await videoSource.add(sample, isFirst ? { keyFrame: true } : undefined);
            isFirst = false;
            if (!stopped) req.onProgress(Math.min(99, Math.round(((clipOffset + at) / total) * 100)));
          } finally {
            sample.close();
          }
        }
        if (isFirst && !stopped) throw new Error('讀不到影片的畫面');
      };
      const addSound = async () => {
        if (!audioSource) return;
        joiner.begin(length);
        if (sound) {
          for await (const sample of new AudioSampleSink(sound).samples(start, end)) {
            const { sampleRate: sourceRate, timestamp } = sample;
            const planes = takePlanes(sample);
            if (stopped) break;
            await addAudio(joiner.push(scalePlanes(planes, gain), sourceRate, timestamp - start));
          }
        }
        if (!stopped) await addAudio(joiner.end());
      };
      // 畫面與聲音同時進行；一邊失敗時讓另一邊也停下來，再回報原因。
      const stopOnError = (error: unknown) => {
        stopped = true;
        throw error;
      };
      const results = await Promise.allSettled([addFrames().catch(stopOnError), addSound().catch(stopOnError)]);
      if (cancelled) return null;
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
      offset += length;
    }

    if (limiter && audioSource) await pack(limiter.end());
    await encodeAudio(blocks.end());
    videoSource.close();
    audioSource?.close();
    await output.finalize();
    if (cancelled || !target.buffer) return null;
    req.onProgress(100);

    const blob = new Blob([target.buffer], { type: spec.blobMime });
    return {
      blob,
      url: URL.createObjectURL(blob),
      fileName: `${req.clips[0]!.file.name.replace(/\.[^.]+$/, '') || 'video'}-merged.${spec.extension}`,
      byteLength: blob.size,
      mimeType: spec.blobMime,
      durationMs: Math.max(1, Math.round(performance.now() - startTime)),
      outputWidth: req.width,
      outputHeight: req.height,
    };
  } catch (error) {
    if (cancelled) return null;
    await output?.cancel().catch(() => undefined);
    throw error;
  } finally {
    for (const input of inputs) input.dispose();
  }
}
