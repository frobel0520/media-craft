import { VideoSampleSink } from 'mediabunny';
import type { Size } from './crop-box';
import { analysisSize, pyramidOf, ShakeWatcher, STILL } from './shake-motion';
import { moveAt, type ShakeFrame, type SteadyPlan } from './shake-path';
import { drawSteady } from './steady-draw';
import { composeVideos, type ComposeRequest } from './video-compose';
import { openVideo } from './video-fast';
import type { ClipTrim } from './video-merge-plan';
import type { VideoRunResult } from './video-runner';

/** 連續算這麼久就讓畫面更新一次。 */
const BREATH_MS = 40;

/** 看完每一格，記下鏡頭怎麼動。取消時回傳 null。 */
export async function readShake(file: File, durationSec: number, signal: AbortSignal, onProgress: (percent: number) => void): Promise<ShakeFrame[] | null> {
  const input = openVideo(file);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('檔案裡沒有影像');
    const frames: ShakeFrame[] = [];
    const watcher = new ShakeWatcher();
    let context: OffscreenCanvasRenderingContext2D | null = null;
    let size: Size = { width: 0, height: 0 };
    let rested = performance.now();
    for await (const sample of new VideoSampleSink(track).samples()) {
      try {
        if (signal.aborted) return null;
        if (!context) {
          size = analysisSize({ width: sample.displayWidth, height: sample.displayHeight });
          context = new OffscreenCanvas(size.width, size.height).getContext('2d', { willReadFrequently: true })!;
          context.imageSmoothingQuality = 'medium';
        }
        sample.draw(context, 0, 0, size.width, size.height);
        frames.push({ at: sample.timestamp, ...watcher.next(pyramidOf(context.getImageData(0, 0, size.width, size.height).data, size)) });
      } finally {
        sample.close();
      }
      if (performance.now() - rested > BREATH_MS) {
        onProgress(Math.min(99, Math.round((frames.at(-1)!.at / durationSec) * 100)));
        await new Promise((resolve) => { setTimeout(resolve); });
        rested = performance.now();
      }
    }
    if (!frames.length) throw new Error('讀不到影片的畫面');
    return frames;
  } finally {
    input.dispose();
  }
}

export interface SteadyRequest extends Pick<ComposeRequest, 'size' | 'formatId' | 'quality' | 'onProgress' | 'registerAbort'> {
  file: File;
  trim: ClipTrim | null;
  plan: SteadyPlan;
}

/** 輸出平穩的影片，聲音照原樣。取消時回傳 null。 */
export function steadyVideo({ file, trim, plan, size, ...request }: SteadyRequest): Promise<VideoRunResult | null> {
  return composeVideos({
    ...request, size, clips: [{ file, trim, volume: 1 }], secondsOf: ([seconds]) => seconds!, suffix: '-steady',
    paint: (context, [frame]) => drawSteady(context, size, frame!, moveAt(plan, frame!.seconds!, frame!.late) ?? STILL),
  });
}
