import { decodeImage } from './decode-image';
import { errorMessage } from './error-message';
import type { GifInfo } from './gif-target';
import type { MediaWasmEngine } from './wasm-client';

export const GIF_BUILD_MAX_FILES = 100;
export const GIF_BUILD_MAX_BYTES = 200 * 1024 * 1024;
export const GIF_BUILD_MAX_SIDE = 1600;
/** 張數 × 尺寸的上限，超過時檔案會大到不實用，也可能用光記憶體。 */
export const GIF_BUILD_MAX_PIXELS = 100_000_000;

export interface GifBuildOptions {
  /** 最長邊；長寬比例以第一張為準，不放大。 */
  side: number;
  /** 比例和第一張不同時：完整放入並留邊，或填滿並裁掉超出的部分。 */
  fit: 'contain' | 'cover';
  /** 留邊與透明處的顏色；null 代表保持透明。 */
  background: string | null;
  /** 用細點混色，照片的漸層才不會出現色塊。 */
  dither: boolean;
  repeat: boolean;
}

export interface GifFrameSource {
  file: File;
  seconds: number;
}

export function gifCanvasSize(width: number, height: number, side: number): { width: number; height: number } {
  const scale = Math.min(1, side / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** 圖片置中後畫在畫布上的位置；填滿時會超出畫布。 */
export function placeImage(
  image: { width: number; height: number }, canvas: { width: number; height: number }, fit: GifBuildOptions['fit'],
): { x: number; y: number; width: number; height: number } {
  const ratios = [canvas.width / image.width, canvas.height / image.height];
  const scale = fit === 'cover' ? Math.max(...ratios) : Math.min(...ratios);
  const [width, height] = [Math.round(image.width * scale), Math.round(image.height * scale)];
  return { x: Math.round((canvas.width - width) / 2), y: Math.round((canvas.height - height) / 2), width, height };
}

/** 一次只解碼一張，張數多也不會用光記憶體。在 Worker 裡執行。 */
export async function buildGif(
  engine: MediaWasmEngine, frames: GifFrameSource[], options: GifBuildOptions, onFrame: (done: number) => void,
): Promise<{ bytes: Uint8Array; info: GifInfo }> {
  let canvas: OffscreenCanvas | null = null;
  let durationMs = 0;
  let tooLarge = false;
  for (const [index, { file, seconds }] of frames.entries()) {
    try {
      const bitmap = await decodeImage(file);
      try {
        if (!canvas) {
          const size = gifCanvasSize(bitmap.width, bitmap.height, options.side);
          tooLarge = size.width * size.height * frames.length > GIF_BUILD_MAX_PIXELS;
          if (tooLarge) break;
          canvas = new OffscreenCanvas(size.width, size.height);
          engine.beginGif(size.width, size.height, options);
        }
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) throw new Error('瀏覽器無法繪製圖片');
        context.clearRect(0, 0, canvas.width, canvas.height);
        if (options.background !== null) {
          context.fillStyle = options.background;
          context.fillRect(0, 0, canvas.width, canvas.height);
        }
        context.imageSmoothingQuality = 'high';
        const { x, y, width, height } = placeImage(bitmap, canvas, options.fit);
        context.drawImage(bitmap, x, y, width, height);
      } finally {
        bitmap.close();
      }
      const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      const delay = Math.max(2, Math.round(seconds * 100));
      engine.addGifFrame(new Uint8Array(pixels.buffer), delay);
      durationMs += delay * 10;
    } catch (failure) {
      throw new Error(`${file.name}：${errorMessage(failure, '無法讀取圖片')}`);
    }
    onFrame(index + 1);
  }
  if (tooLarge) throw new Error('張數與尺寸合計太大，請縮小尺寸或減少張數');
  if (!canvas) throw new Error('請先加入圖片');
  return { bytes: engine.finishGif(), info: { width: canvas.width, height: canvas.height, frames: frames.length, durationMs } };
}
