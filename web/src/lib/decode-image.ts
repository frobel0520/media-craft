/** 訊息可以直接顯示給使用者的讀檔錯誤。 */
export class UnreadableImageError extends Error {}

/** 解碼圖片；失敗時改用看得懂的說明，瀏覽器原本只給英文訊息。 */
export async function decodeImage(source: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(source, { imageOrientation: 'from-image' });
  } catch {
    throw new UnreadableImageError('無法讀取這張圖片。檔案可能損壞，或這個瀏覽器不支援它的格式（例如 HEIC）。');
  }
}
