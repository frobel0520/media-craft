import { decodeImage } from './decode-image';
import { editedName } from './edited-name';

/** 一次替多張圖片套用同一組設定的工具，共用同樣的限制。 */
export const BATCH_IMAGE_ACCEPT = '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp';
export const BATCH_MAX_FILES = 50;
export const BATCH_MAX_BYTES = 200 * 1024 * 1024;
export const BATCH_MAX_PIXELS = 24_000_000;
export const BATCH_MAX_SIDE = 8192;
const ACCEPTED = /\.(jpe?g|png|webp)$/i;

export function validateBatchImages(files: readonly File[]): string | null {
  if (files.length > BATCH_MAX_FILES) return `最多 ${BATCH_MAX_FILES} 張圖片`;
  if (files.some((file) => !file.size || !ACCEPTED.test(file.name))) return '請選取非空白的 JPEG、PNG 或 WebP 圖片';
  if (files.reduce((sum, file) => sum + file.size, 0) > BATCH_MAX_BYTES) return '合計不得超過 200 MB';
  return null;
}

export async function decodeBatchImage(file: Blob): Promise<ImageBitmap> {
  const bitmap = await decodeImage(file);
  if (bitmap.width > BATCH_MAX_SIDE || bitmap.height > BATCH_MAX_SIDE || bitmap.width * bitmap.height > BATCH_MAX_PIXELS) {
    bitmap.close();
    throw new Error('單張不得超過 2,400 萬像素，任一邊不得超過 8,192 px');
  }
  return bitmap;
}

/**
 * 存成和原圖一樣的格式；JPEG 存不了透明，要透明時改存 PNG。
 * 從畫布重新存檔，也會去掉原圖的 EXIF 與拍攝地點。
 */
export async function saveBatchImage(canvas: OffscreenCanvas, source: File, suffix: string, transparent = false): Promise<File> {
  const wanted = /\.webp$/i.test(source.name) ? 'image/webp' : /\.jpe?g$/i.test(source.name) && !transparent ? 'image/jpeg' : 'image/png';
  let blob = await canvas.convertToBlob({ type: wanted, quality: 0.92 });
  if (blob.type !== wanted) blob = await canvas.convertToBlob({ type: 'image/png' });
  return new File([blob], editedName(source.name, blob.type, suffix), { type: blob.type });
}
