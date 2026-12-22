import type { ProcessOptions } from '../types';
import type { OutputPlan } from './image-file';

/** 依規劃把圖片裁切、旋轉、翻轉後畫滿整張畫布。 */
export function drawPlan(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  source: CanvasImageSource,
  plan: OutputPlan,
  options: Pick<ProcessOptions, 'rotate' | 'flipH' | 'flipV'>,
): void {
  const { width, height } = ctx.canvas;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(width / 2, height / 2);
  ctx.rotate((options.rotate * Math.PI) / 180);
  ctx.scale(options.flipH ? -1 : 1, options.flipV ? -1 : 1);
  const [drawW, drawH] = plan.rotated ? [height, width] : [width, height];
  const { sx, sy, sw, sh } = plan.crop;
  ctx.drawImage(source, sx, sy, sw, sh, -drawW / 2, -drawH / 2, drawW, drawH);
}
