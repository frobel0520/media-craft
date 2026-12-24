import { formatBytes } from './format';
import type { GifEdit } from './gif-edit';
import { startGifFrames } from './gif-job';

export type GifImageType = 'image/png' | 'image/jpeg';

export interface GifImage {
  file: File;
  /** 這一格停留多久（1/100 秒）。 */
  delay: number;
}

export interface GifImagesRequest {
  wasmUrl: string;
  buffer: ArrayBuffer;
  /** 檔名去掉 .gif 的部分。 */
  baseName: string;
  edit: Pick<GifEdit, 'area' | 'turn' | 'frames' | 'layers'>;
  type: GifImageType;
  /** JPEG 不能透明，透明的地方填這個顏色。 */
  background: string;
  onProgress: (percent: number) => void;
}

/** 圖片全部留在記憶體裡，合計不超過這麼大。 */
export const GIF_IMAGES_MAX_BYTES = 1024 ** 3;

/** 編號補零，檔案才會依順序排列；只有一格時不加編號。 */
export function gifImageName(baseName: string, index: number, count: number, type: GifImageType): string {
  const number = count > 1 ? `-${String(index + 1).padStart(String(count).length, '0')}` : '';
  return `${baseName || 'gif'}${number}.${type === 'image/jpeg' ? 'jpg' : 'png'}`;
}

/** 把每一格各存成一張圖片。`signal` 中止時丟出錯誤。 */
export async function gifToImages({ wasmUrl, buffer, baseName, edit, type, background, onProgress }: GifImagesRequest, signal: AbortSignal): Promise<GifImage[]> {
  const images: GifImage[] = [];
  let bytes = 0;
  let canvas: OffscreenCanvas | null = null;
  for await (const { image, delay, count } of startGifFrames({ type: 'frames', wasmUrl, buffer, edit: { ...edit, order: 'forward', speed: 1 } }, signal)) {
    canvas ??= new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext('2d')!;
    // 直接放進像素，顏色和透明都和 GIF 一模一樣。
    context.putImageData(image, 0, 0);
    if (type === 'image/jpeg') {
      context.globalCompositeOperation = 'destination-over';
      context.fillStyle = background;
      context.fillRect(0, 0, image.width, image.height);
    }
    const blob = await canvas.convertToBlob({ type, quality: 0.92 });
    signal.throwIfAborted();
    bytes += blob.size;
    if (bytes > GIF_IMAGES_MAX_BYTES) throw new Error(`圖片合計超過 ${formatBytes(GIF_IMAGES_MAX_BYTES)}，請改選 JPEG，或裁切成較小的範圍`);
    images.push({ file: new File([blob], gifImageName(baseName, images.length, count, type), { type }), delay });
    onProgress(Math.min(99, Math.floor((images.length / count) * 100)));
  }
  return images;
}
