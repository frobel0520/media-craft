import { canShade, keyCanvas } from './chroma-shader';
import type { Size } from './crop-box';
import type { ComposeFrame } from './video-compose';
import { placeInside } from './video-layout-plan';
import { placeFront, visiblePart, type KeyLook } from './video-key-plan';

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** 前景去掉布幕，疊在背景上。預覽和輸出共用，畫面才會一樣。 */
export class KeyPainter {
  private readonly layer = new OffscreenCanvas(1, 1);
  private readonly context = this.layer.getContext('2d', { willReadFrequently: !canShade() })!;

  /** `back` 是顏色、圖片或影片的畫面；null 是透明。`keyed` 是 false 時照原樣畫，給使用者點選布幕的顏色。 */
  paint(context: Context, canvas: Size, front: ComposeFrame | null, back: ComposeFrame | string | null, look: KeyLook, keyed = true): void {
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (typeof back === 'string') {
      context.fillStyle = back;
      context.fillRect(0, 0, canvas.width, canvas.height);
    } else if (back) {
      const { x, y, width, height } = placeInside(back, { x: 0, y: 0, ...canvas }, 'cover');
      back.draw(context, x, y, width, height);
    }
    if (!front) return;
    const { whole, shown } = placeFront(front, canvas, look);
    const part = visiblePart(shown, canvas);
    if (!part) return;
    // 只算看得到的部分。
    const { layer } = this;
    if (layer.width !== part.width || layer.height !== part.height) Object.assign(layer, { width: part.width, height: part.height });
    this.context.imageSmoothingQuality = 'high';
    this.context.clearRect(0, 0, part.width, part.height);
    front.draw(this.context, whole.x - part.x, whole.y - part.y, whole.width, whole.height);
    const picture = keyed ? keyCanvas(this.context, look) : layer;
    context.save();
    context.beginPath();
    context.rect(shown.x, shown.y, shown.width, shown.height);
    context.clip();
    context.drawImage(picture, part.x, part.y);
    context.restore();
  }
}
