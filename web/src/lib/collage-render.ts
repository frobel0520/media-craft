import {
  COLLAGE_LIMITS, COLLAGE_SMALL_LIMITS, layoutCollage, type Collage, type CollageOptions, type Size, type Trim,
} from './collage';
import { decodeImage } from './decode-image';
import { errorMessage } from './error-message';
import { readRowSignature, type RowSignature } from './screenshot-overlap';

/** 預覽用的縮小圖，短邊最多這麼大。 */
const PREVIEW_SIDE = 540;
/** 比這更大的通常是照片而不是截圖，不找重複內容。 */
const SIGNATURE_MAX_PIXELS = 16_000_000;

export interface LoadedImage extends Size {
  preview: ImageBitmap;
  signature: RowSignature | null;
}

export type CollageType = 'image/jpeg' | 'image/png';

export interface CollageJob {
  images: Array<Size & { file: File }>;
  trims: Trim[];
  options: CollageOptions;
  format: CollageType;
  quality: number;
}

export async function loadCollageImage(file: File): Promise<LoadedImage> {
  const bitmap = await decodeImage(file);
  try {
    const { width, height } = bitmap;
    let signature: RowSignature | null = null;
    if (width * height <= SIGNATURE_MAX_PIXELS) {
      const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
      context?.drawImage(bitmap, 0, 0);
      if (context) signature = readRowSignature(context.getImageData(0, 0, width, height).data, width, height);
    }
    const scale = Math.min(1, PREVIEW_SIDE / Math.min(width, height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('瀏覽器無法繪製圖片');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return { width, height, preview: canvas.transferToImageBitmap(), signature };
  } finally {
    bitmap.close();
  }
}

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** 以 `scale` 倍畫出一張圖片；`image` 可以是縮小過的預覽圖，`original` 是原圖寬度。 */
export function drawPlacement(
  context: Context2D, image: ImageBitmap, original: number, { source, target }: Collage['placements'][number], scale = 1,
): void {
  const ratio = image.width / original;
  context.imageSmoothingQuality = 'high';
  context.drawImage(
    image, source.x * ratio, source.y * ratio, source.width * ratio, source.height * ratio,
    target.x * scale, target.y * scale, target.width * scale, target.height * scale,
  );
}

/** 超過裝置上限的畫布不一定會報錯，有時只是什麼都畫不上去，所以在角落試畫一點。 */
function openCanvas({ width, height }: Size, background: string): OffscreenCanvasRenderingContext2D | null {
  try {
    const context = new OffscreenCanvas(width, height).getContext('2d');
    if (!context) return null;
    context.fillStyle = background;
    context.fillRect(0, 0, width, height);
    return context.getImageData(width - 1, height - 1, 1, 1).data[3] === 255 ? context : null;
  } catch {
    return null;
  }
}

/** 一次只解碼一張原圖。在 Worker 裡執行。 */
export async function renderCollage(
  { images, trims, options, format, quality }: CollageJob, onImage: (done: number) => void,
): Promise<{ blob: Blob; width: number; height: number; reduced: boolean }> {
  for (const limits of [COLLAGE_LIMITS, COLLAGE_SMALL_LIMITS]) {
    const collage = layoutCollage(images, options, limits, trims);
    const context = openCanvas(collage, options.background);
    if (!context) continue;
    for (const [index, { file, width }] of images.entries()) {
      try {
        const bitmap = await decodeImage(file);
        try {
          drawPlacement(context, bitmap, width, collage.placements[index]);
        } finally {
          bitmap.close();
        }
      } catch (failure) {
        throw new Error(`${file.name}：${errorMessage(failure, '無法讀取圖片')}`);
      }
      onImage(index + 1);
    }
    const blob = await context.canvas.convertToBlob({ type: format, quality });
    return { blob, width: collage.width, height: collage.height, reduced: collage.reduced };
  }
  throw new Error('這個裝置畫不出這麼大的圖片，請縮小尺寸或減少張數');
}
