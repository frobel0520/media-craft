import { type VideoSample, VideoSampleSink } from 'mediabunny';
import type { Size } from './crop-box';
import { FrameCleaner } from './frame-cleaner';
import { composeVideos, type ComposeRequest } from './video-compose';
import { openVideo } from './video-fast';
import type { ClipTrim } from './video-merge-plan';
import type { VideoRunResult } from './video-runner';

/** 先看附近的幾格，第一格才有東西可以平均。 */
const LEAD = 5;
/** 畫面很大時少看幾格，比較不佔記憶體。 */
const BIG_LEAD = 2;
const BIG = 4_000_000;
/** 後面不夠時，往前找這麼多秒。 */
const BEFORE_SEC = 1;

/**
 * 第 `at` 秒附近的幾格，最後一格就是第 `at` 秒，前面的是離它最近的。
 * 每一格都會和前一格平均，所以先餵後面的格子（倒著來）；接近結尾、後面沒有了，才用前面的。
 */
export async function framesNear(file: File, at: number, size: Size, signal: AbortSignal): Promise<ImageData[]> {
  const lead = size.width * size.height > BIG ? BIG_LEAD : LEAD;
  const input = openVideo(file);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('檔案裡沒有影像');
    const sink = new VideoSampleSink(track);
    const context = new OffscreenCanvas(size.width, size.height).getContext('2d', { willReadFrequently: true })!;
    context.imageSmoothingQuality = 'high';
    const read = (sample: VideoSample) => {
      try {
        return readFrame(context, size, sample);
      } finally {
        sample.close();
      }
    };
    const after: ImageData[] = [];
    for await (const sample of sink.samples(at)) {
      after.push(read(sample));
      if (after.length > lead || signal.aborted) break;
    }
    if (after.length > lead || signal.aborted) return after.reverse();
    const before: ImageData[] = [];
    for await (const sample of sink.samples(Math.max(await track.getFirstTimestamp(), at - BEFORE_SEC), at + 1e-4)) {
      before.push(read(sample));
      if (before.length > lead + 1) before.shift();
      if (signal.aborted) break;
    }
    const best = before.length > after.length ? before : after.reverse();
    if (!best.length) throw new Error('讀不到影片的畫面');
    return best;
  } finally {
    input.dispose();
  }
}

type Drawable = Pick<VideoSample, 'draw'>;

function readFrame(context: OffscreenCanvasRenderingContext2D, { width, height }: Size, frame: Drawable): ImageData {
  frame.draw(context, 0, 0, width, height);
  return context.getImageData(0, 0, width, height);
}

/** 依序處理，回傳最後一格。取消時回傳 null。 */
export async function cleanLast(frames: readonly ImageData[], strength: number, signal: AbortSignal): Promise<ImageData | null> {
  const last = frames.at(-1)!;
  const cleaner = await FrameCleaner.open(last);
  try {
    let cleaned: ImageData | null = null;
    for (const frame of frames) {
      if (signal.aborted) return null;
      cleaned = await cleaner.clean(frame, strength);
    }
    return cleaned;
  } finally {
    cleaner.close();
  }
}

export interface CleanRequest extends Pick<ComposeRequest, 'size' | 'formatId' | 'quality' | 'onProgress' | 'registerAbort'> {
  file: File;
  trim: ClipTrim | null;
  strength: number;
}

/** 輸出去雜訊的影片，聲音照原樣。取消時回傳 null。 */
export async function cleanVideo({ file, trim, strength, size, registerAbort, ...request }: CleanRequest): Promise<VideoRunResult | null> {
  const controller = new AbortController();
  const desk = new OffscreenCanvas(size.width, size.height).getContext('2d', { willReadFrequently: true })!;
  desk.imageSmoothingQuality = 'high';
  let cleaner: FrameCleaner | null = null;
  let shown: { seconds: number; image: ImageData } | null = null;
  try {
    return await composeVideos({
      ...request, size, clips: [{ file, trim, volume: 1 }], secondsOf: ([seconds]) => seconds!, suffix: '-clean',
      registerAbort: (stop) => registerAbort(() => {
        controller.abort();
        stop();
      }),
      paint: async (context, [frame]) => {
        const seconds = frame!.seconds!;
        if (!cleaner) {
          cleaner = await FrameCleaner.open(size);
          const near = await framesNear(file, seconds, size, controller.signal);
          for (const each of near.slice(0, -1)) {
            if (controller.signal.aborted) return;
            await cleaner.clean(each, strength);
          }
        }
        // 每秒格數比原本多時，同一格會出現好幾次，不能當成新的一格來平均。
        if (shown?.seconds !== seconds) shown = { seconds, image: await cleaner.clean(readFrame(desk, size, frame!), strength) };
        context.putImageData(shown.image, 0, 0);
      },
    });
  } finally {
    (cleaner as FrameCleaner | null)?.close();
  }
}
