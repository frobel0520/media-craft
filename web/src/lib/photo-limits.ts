/** 手機拍得到的最大照片：iPhone 是 4,800 萬像素，許多 Android 手機是 5,000 萬像素。 */
export const PHOTO_MAX_PIXELS = 50_000_000;
/** WebP 每邊最多 16,383 px，再大就存不回原本的格式。 */
export const PHOTO_MAX_SIDE = 16_383;
export const PHOTO_MAX_BYTES = 50 * 1024 * 1024;
export const PHOTO_LIMITS = '最大 50 MB、5,000 萬像素';

export function checkPhotoSize(width: number, height: number, pixels = PHOTO_MAX_PIXELS, side = PHOTO_MAX_SIDE) {
  if (width * height <= pixels && Math.max(width, height) <= side) return;
  const count = (value: number) => Math.round(value).toLocaleString('en-US');
  const limit = width * height > pixels ? `最多 ${count(pixels / 10_000)} 萬像素` : `每邊最多 ${count(side)} px`;
  throw new Error(`這張圖片是 ${count(width)} × ${count(height)}，${limit}。請先用「調整圖片尺寸」縮小`);
}
