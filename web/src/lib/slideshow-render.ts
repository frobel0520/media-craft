import { BufferTarget, canEncodeVideo, Output, Quality, VideoSample, VideoSampleSource } from 'mediabunny';
import type { VideoMusic } from './music-track';
import { SlidePainter, type Slide, type SlideLook } from './slideshow-draw';
import { SLIDE_FPS } from './slideshow-plan';
import { getVideoFormatSpec, type VideoOutputFormatId } from './video-compress';
import { CODECS, createFormat } from './video-fast';
import { transcodeWithSound } from './video-sound';
import type { VideoRunResult } from './video-runner';

export interface SlideshowRequest {
  slides: readonly Slide[];
  look: SlideLook;
  music: VideoMusic | null;
  formatId: VideoOutputFormatId;
  width: number;
  height: number;
  videoBitsPerSecond: number;
  audioBitsPerSecond: number;
  onProgress: (percent: number) => void;
  registerAbort: (stop: () => void) => void;
}

/** 只有畫面，沒有聲音。取消時回傳 null。 */
async function renderPictures(req: SlideshowRequest): Promise<VideoRunResult | null> {
  const startTime = performance.now();
  const spec = getVideoFormatSpec(req.formatId);
  const codec = CODECS[req.formatId];
  const quality = new Quality({ bitrate: req.videoBitsPerSecond });
  let output: Output | null = null;
  let cancelled = false;
  req.registerAbort(() => {
    cancelled = true;
    void output?.cancel().catch(() => undefined);
  });
  if (!(await canEncodeVideo(codec, { width: req.width, height: req.height, quality }))) {
    throw new Error('這個瀏覽器無法輸出這個尺寸，請改選較小的尺寸或其他格式');
  }

  try {
    const painter = new SlidePainter(req.slides, req.look, req.width, req.height);
    const canvas = new OffscreenCanvas(req.width, req.height);
    const context = canvas.getContext('2d', { alpha: false })!;
    const target = new BufferTarget();
    output = new Output({ format: createFormat(spec.extension), target });
    const source = new VideoSampleSource({ codec, quality, onEncoderConfig: (config) => { config.framerate = SLIDE_FPS; } });
    output.addVideoTrack(source);
    if (cancelled) return null;
    await output.start();

    const frames = Math.max(1, Math.round(painter.totalSec * SLIDE_FPS));
    let drawn = '';
    for (let frame = 0; frame < frames; frame++) {
      const timestamp = frame / SLIDE_FPS;
      const waiting = painter.prepare(timestamp);
      if (waiting) await waiting;
      if (cancelled) return null;
      const state = painter.stateAt(timestamp);
      if (state !== drawn) painter.draw(context, timestamp);
      drawn = state;
      const sample = new VideoSample(canvas, { timestamp, duration: 1 / SLIDE_FPS });
      try {
        await source.add(sample);
      } finally {
        sample.close();
      }
      if (!cancelled) req.onProgress(Math.min(99, Math.round((frame / frames) * 100)));
    }
    source.close();
    await output.finalize();
    if (cancelled || !target.buffer) return null;
    req.onProgress(100);

    const blob = new Blob([target.buffer], { type: spec.blobMime });
    return {
      blob,
      url: URL.createObjectURL(blob),
      fileName: `${req.slides[0]!.file.name.replace(/\.[^.]+$/, '') || 'photos'}-slideshow.${spec.extension}`,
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
  }
}

/** 把照片依序做成影片，有選音樂時再加上去。取消時回傳 null。 */
export function buildSlideshow(req: SlideshowRequest): Promise<VideoRunResult | null> {
  if (!req.music) return renderPictures(req);
  return transcodeWithSound({ ...req, file: req.slides[0]!.file, speed: 1, trimStartSec: 0 }, { music: req.music, originalVolume: 0 }, renderPictures);
}
