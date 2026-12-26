import type { Size } from './crop-box';
import { readPhoto } from './retouch-canvas';
import type { Pixels } from './scan-detect';
import { SCAN_MAX_BYTES } from './scan-flatten';

const LIMITS = { bytes: SCAN_MAX_BYTES, pixels: 64_000_000, side: 10_000 };
/** iPhone 的畫布最多 1,677 萬像素。 */
const WORK_PIXELS = 16_000_000;

/** 讀出照片的像素；`side` 是最長邊的上限，預覽用小一點的就好。`paper` 把透明的地方當成白紙。 */
export async function readPixels(file: File, wasmUrl: string, side = Infinity, paper = true): Promise<{ photo: Pixels; original: Size }> {
  const { bitmap } = await readPhoto(file, LIMITS, wasmUrl);
  try {
    const { width, height } = bitmap;
    const scale = Math.min(1, side / Math.max(width, height), Math.sqrt(WORK_PIXELS / (width * height)));
    const canvas = new OffscreenCanvas(Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale)));
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('記憶體不足，請關閉其他分頁後再試');
    if (paper) {
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return { photo: context.getImageData(0, 0, canvas.width, canvas.height), original: { width, height } };
  } finally {
    bitmap.close();
  }
}
