import { drawWatermark, type WatermarkOptions } from './watermark';

/** 加在影片上的文字或商標。時間以原本的影片為準，不受剪片段與變速影響。 */
export interface VideoMark {
  options: WatermarkOptions;
  startSec: number;
  /** 整部影片都要出現時是 Infinity。 */
  endSec: number;
}

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** 知道這一格什麼時候結束時，只要有一部分在時間內就出現。 */
export const markVisibleAt = ({ startSec, endSec }: Pick<VideoMark, 'startSec' | 'endSec'>, timeSec: number, frameEnd = timeSec) =>
  (timeSec >= startSec || frameEnd > startSec) && timeSec < endSec;

/** 每一格都一樣，所以只畫一次再重複蓋上去。平鋪的文字可能有幾百個，逐格重畫會很慢。 */
export function markPainter(mark: VideoMark | null, width: number, height: number): ((context: Context2D, timeSec: number) => void) | null {
  if (!mark) return null;
  const layer = new OffscreenCanvas(width, height);
  drawWatermark(layer.getContext('2d')!, width, height, mark.options);
  return (context, timeSec) => {
    if (markVisibleAt(mark, timeSec)) context.drawImage(layer, 0, 0);
  };
}
