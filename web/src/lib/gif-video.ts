import { BufferTarget, canEncodeVideo, Output, Quality, VideoSample, VideoSampleSource } from 'mediabunny';
import { gifVideoBitrate, splitDelay, type GifEdit } from './gif-edit';
import { startGifFrames } from './gif-job';
import { getVideoFormatSpec, type VideoOutputFormatId } from './video-compress';
import { CODECS, createFormat } from './video-fast';

export interface GifVideoRequest {
  wasmUrl: string;
  buffer: ArrayBuffer;
  edit: GifEdit;
  formatId: VideoOutputFormatId;
  /** 重複播幾次。 */
  times: number;
  /** 影片不能透明，透明的地方填這個顏色。 */
  background: string;
  onProgress: (percent: number) => void;
}

export interface GifVideoResult {
  blob: Blob;
  width: number;
  height: number;
  durationMs: number;
}

/** 逐格取出 GIF 的畫面並編碼成影片。`signal` 中止時丟出錯誤。 */
export async function gifToVideo({ wasmUrl, buffer, edit, formatId, times, background, onProgress }: GifVideoRequest, signal: AbortSignal): Promise<GifVideoResult> {
  const spec = getVideoFormatSpec(formatId);
  const target = new BufferTarget();
  const output = new Output({ format: createFormat(spec.extension), target });
  let canvas: OffscreenCanvas | null = null;
  let source: VideoSampleSource | null = null;
  let elapsed = 0;
  try {
    for (let round = 0; round < times; round++) {
      const frames = startGifFrames({ type: 'frames', wasmUrl, buffer, edit }, signal);
      let done = 0;
      for await (const { image, delay, count } of frames) {
        // 影片編碼的寬高要是偶數，奇數時少一排。
        const [width, height] = [image.width & ~1, image.height & ~1];
        if (!canvas || !source) {
          const codec = CODECS[formatId];
          const quality = new Quality({ bitrate: gifVideoBitrate(width, height) });
          if (!width || !height || !(await canEncodeVideo(codec, { width, height, quality }))) {
            throw new Error('這個瀏覽器無法輸出這個尺寸，請改選較大的範圍或其他格式');
          }
          canvas = new OffscreenCanvas(width, height);
          source = new VideoSampleSource({ codec, quality, onEncoderConfig: (config) => { config.framerate = 30; } });
          output.addVideoTrack(source);
          await output.start();
        }
        const context = canvas.getContext('2d', { alpha: false })!;
        context.fillStyle = background;
        context.fillRect(0, 0, width, height);
        const bitmap = await createImageBitmap(image);
        context.drawImage(bitmap, 0, 0);
        bitmap.close();
        for (const time of splitDelay(elapsed, delay)) {
          signal.throwIfAborted();
          const sample = new VideoSample(canvas, time);
          try {
            await source.add(sample);
          } finally {
            sample.close();
          }
        }
        elapsed += delay;
        onProgress(Math.min(99, Math.floor(((round + ++done / count) / times) * 100)));
      }
    }
    source?.close();
    await output.finalize();
  } catch (failure) {
    if (output.state !== 'finalized') await output.cancel().catch(() => undefined);
    throw failure;
  }
  return { blob: new Blob([target.buffer!], { type: spec.blobMime }), width: canvas!.width, height: canvas!.height, durationMs: elapsed * 10 };
}
