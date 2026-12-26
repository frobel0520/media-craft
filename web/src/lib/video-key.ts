import { CanvasSink } from 'mediabunny';
import { guessKey } from './chroma-key';
import type { Size } from './crop-box';
import { decodeImage } from './decode-image';
import { composeVideos, type ComposeRequest } from './video-compose';
import { openVideo } from './video-fast';
import { KeyPainter } from './video-key-draw';
import type { KeyLook } from './video-key-plan';
import type { ClipTrim } from './video-merge-plan';
import type { VideoRunResult } from './video-runner';

/** 顏色、圖片、影片，或透明。 */
export type KeyBack = { kind: 'color'; color: string } | { kind: 'picture'; file: File } | { kind: 'video'; file: File } | { kind: 'none' };

export interface KeyRequest extends Pick<ComposeRequest, 'formatId' | 'quality' | 'onProgress' | 'registerAbort'> {
  file: File;
  trim: ClipTrim | null;
  back: KeyBack;
  size: Size;
  look: KeyLook;
  volume: number;
  /** 背景影片的音量。 */
  backVolume: number;
}

const SAMPLE_WIDTH = 320;
/** 從這幾個地方各拿一格；開頭可能是淡入的黑畫面。 */
const SAMPLE_AT = [0.1, 0.5, 0.9];

/** 看幾格畫面，找出布幕的顏色與適合的強度；找不到時是 null。 */
export async function findScreen(file: File, durationSec: number): Promise<ReturnType<typeof guessKey>> {
  const input = openVideo(file);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return null;
    const [first, sink] = [await track.getFirstTimestamp(), new CanvasSink(track, { width: SAMPLE_WIDTH, poolSize: 1 })];
    for (const part of SAMPLE_AT) {
      const frame = await sink.getCanvas(first + Math.max(0, durationSec - first) * part);
      if (!frame) continue;
      const { width, height } = frame.canvas;
      const context = frame.canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
      const found = guessKey(context.getImageData(0, 0, width, height).data, width, height);
      if (found) return found;
    }
    return null;
  } finally {
    input.dispose();
  }
}

/** 去掉綠幕並換上背景，長度照綠幕影片。取消時回傳 null。 */
export async function keyVideo({ file, trim, back, size, look, volume, backVolume, ...request }: KeyRequest): Promise<VideoRunResult | null> {
  const picture = back.kind === 'picture' ? await decodeImage(back.file) : null;
  const painter = new KeyPainter();
  try {
    return await composeVideos({
      ...request, size,
      clips: [{ file, trim, volume }, ...(back.kind === 'video' ? [{ file: back.file, trim: null, volume: backVolume, loops: true }] : [])],
      secondsOf: ([seconds]) => seconds!,
      transparent: back.kind === 'none',
      suffix: back.kind === 'none' ? '-transparent' : '-background',
      paint: (context, [front, scenery]) => painter.paint(context, size, front!,
        picture ? { width: picture.width, height: picture.height, draw: (to, ...box) => to.drawImage(picture, ...box) }
          : back.kind === 'color' ? back.color : scenery ?? null, look),
    });
  } finally {
    picture?.close();
  }
}
