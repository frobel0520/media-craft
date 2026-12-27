import type { Box, Size } from './crop-box';
import { drawWatermark, layoutWatermark, type MarkOffset, type WatermarkOptions } from './watermark';

/** 加在影片上的文字或商標。時間以原本的影片為準，不受剪片段與變速影響。 */
export interface VideoMark {
  options: WatermarkOptions;
  startSec: number;
  /** 整部影片都要出現時是 Infinity。 */
  endSec: number;
}

/** 每一個都要先畫好放著，太多會占很多記憶體。 */
export const MAX_MARKS = 20;

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** 知道這一格什麼時候結束時，只要有一部分在時間內就出現。 */
export const markVisibleAt = ({ startSec, endSec }: Pick<VideoMark, 'startSec' | 'endSec'>, timeSec: number, frameEnd = timeSec) =>
  (timeSec >= startSec || frameEnd > startSec) && timeSec < endSec;

/** 文字或商標占的範圍；平鋪時是整個畫面。`context` 只用來量文字的寬度。 */
export function markBox(context: Context2D, { width, height }: Size, options: WatermarkOptions): Box {
  if (options.position === 'tile') return { x: 0, y: 0, width, height };
  const { box, anchors: [center] } = layoutWatermark(context, width, height, options);
  return { x: center!.x - box.width / 2, y: center!.y - box.height / 2, width: box.width, height: box.height };
}

/** 拖到 `box` 之後離原本的位置多遠。比畫面還寬或還高時，那個方向不能移動。 */
export function offsetAt(context: Context2D, size: Size, options: WatermarkOptions, box: Box): MarkOffset {
  const base = markBox(context, size, { ...options, offset: undefined });
  const { x, y } = options.offset ?? { x: 0, y: 0 };
  return {
    x: base.width > size.width ? x : (box.x - base.x) / size.width,
    y: base.height > size.height ? y : (box.y - base.y) / size.height,
  };
}

/** 每一格都一樣，所以只畫一次再重複蓋上去。平鋪的文字可能有幾百個，逐格重畫會很慢。只留有內容的範圍，放很多個時才不占記憶體。 */
export function markPainter(mark: VideoMark, width: number, height: number): (context: Context2D, timeSec: number) => void {
  const { options } = mark;
  const box = markBox(new OffscreenCanvas(1, 1).getContext('2d')!, { width, height }, options);
  // 陰影與字的筆畫會超出量到的範圍一些。
  const spill = options.position === 'tile' ? 0 : options.mark.kind === 'text' ? box.height * 0.6 : 1;
  const [left, top] = [Math.max(0, Math.floor(box.x - spill)), Math.max(0, Math.floor(box.y - spill))];
  const right = Math.min(width, Math.ceil(box.x + box.width + spill));
  const bottom = Math.min(height, Math.ceil(box.y + box.height + spill));
  if (right <= left || bottom <= top) return () => undefined;
  const layer = new OffscreenCanvas(right - left, bottom - top);
  const context = layer.getContext('2d')!;
  context.translate(-left, -top);
  drawWatermark(context, width, height, options);
  return (target, timeSec) => {
    if (markVisibleAt(mark, timeSec)) target.drawImage(layer, left, top);
  };
}
