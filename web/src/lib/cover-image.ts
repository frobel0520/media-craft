import type { Cover } from './song-tags';

export const COVER_ACCEPT = 'image/jpeg,image/png,image/webp,image/avif,image/gif,image/bmp';
/** 播放器顯示的封面不會更大；每首歌都存一份，太大會浪費空間。 */
const COVER_MAX_SIDE = 1000;

/** 縮小並存成 JPEG，舊播放器才顯示得出來；重新存過也會清掉照片裡的拍攝地點。 */
export async function makeCover(file: Blob, square: boolean): Promise<Cover> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('無法讀取這張圖片，請改用 JPEG、PNG 或 WebP');
  }
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    const [fromWidth, fromHeight] = square ? [side, side] : [bitmap.width, bitmap.height];
    const scale = Math.min(1, COVER_MAX_SIDE / Math.max(fromWidth, fromHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(fromWidth * scale));
    canvas.height = Math.max(1, Math.round(fromHeight * scale));
    const context = canvas.getContext('2d')!;
    // JPEG 沒有透明，透明的地方變成白色。
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, (bitmap.width - fromWidth) / 2, (bitmap.height - fromHeight) / 2, fromWidth, fromHeight, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
    if (!blob) throw new Error('無法處理這張圖片');
    return { mimeType: 'image/jpeg', data: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
  } finally {
    bitmap.close();
  }
}
