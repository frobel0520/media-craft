import type { Box } from './crop-box';

/** 塗黑後的頁面要印得清楚，又不能太大。 */
export const REDACT_DPI = 200;

/** 在整頁的圖片上畫黑塊。`boxes` 是占頁面的比例；往外取整數像素，邊緣才不會露出原本的內容。 */
export async function blackOut(picture: Blob, boxes: readonly Box[]): Promise<ArrayBuffer> {
  const bitmap = await createImageBitmap(picture);
  const canvas = document.createElement('canvas');
  try {
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0);
    ctx.fillStyle = '#000000';
    for (const { x, y, width, height } of boxes) {
      const [left, top] = [Math.floor(x * canvas.width), Math.floor(y * canvas.height)];
      ctx.fillRect(left, top, Math.ceil((x + width) * canvas.width) - left, Math.ceil((y + height) * canvas.height) - top);
    }
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
    if (!blob) throw new Error('Cannot encode the page');
    return await blob.arrayBuffer();
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}
