import type { Size } from './crop-box';
import type { Motion } from './shake-motion';
import type { ComposeFrame } from './video-compose';

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** 把一格移回平穩的位置，畫滿整個畫布。預覽和輸出共用，畫面才會一樣。 */
export function drawSteady(context: Context, { width, height }: Size, frame: ComposeFrame, { x, y, angle, zoom }: Motion): void {
  context.save();
  context.translate(width / 2 + x * width, height / 2 + y * width);
  context.rotate(angle);
  context.scale(Math.exp(zoom), Math.exp(zoom));
  frame.draw(context, -width / 2, -height / 2, width, height);
  context.restore();
}
