import type { ProcessOptions } from '../types';
import type { OutputPlan } from './image-file';

/** 依規劃把圖片轉正、裁切、旋轉、翻轉後畫滿整張畫布。 */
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
  if (plan.tilt) {
    const { angle, from, to } = plan.tilt;
    ctx.scale(drawW / sw, drawH / sh);
    ctx.translate(to.width / 2 - sx - sw / 2, to.height / 2 - sy - sh / 2);
    ctx.rotate((angle * Math.PI) / 180);
    ctx.drawImage(source, -from.width / 2, -from.height / 2, from.width, from.height);
    return;
  }
  ctx.drawImage(source, sx, sy, sw, sh, -drawW / 2, -drawH / 2, drawW, drawH);
}
