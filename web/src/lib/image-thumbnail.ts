import { decodeImage } from './decode-image';

const SIDE = 320;
/** 一次只解碼一張，避免同時載入多張大圖。 */
let queue: Promise<unknown> = Promise.resolve();

/** 產生縮圖網址，用完要自行釋放。輪到時已經不需要就回傳 null。 */
export function createThumbnail(file: File, isWanted: () => boolean): Promise<string | null> {
  const job = queue.then(async () => {
    if (!isWanted()) return null;
    const bitmap = await decodeImage(file);
    try {
      const scale = Math.min(1, SIDE / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d')!;
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
      if (!blob) throw new Error('Cannot encode the thumbnail');
      return URL.createObjectURL(blob);
    } finally {
      bitmap.close();
    }
  });
  queue = job.catch(() => undefined);
  return job;
}
