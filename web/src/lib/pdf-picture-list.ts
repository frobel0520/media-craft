/** 從 PDF 找到的一張圖片。 */
export interface FoundPicture {
  /** 第一次出現在第幾頁，從 0 起算。 */
  page: number;
  width: number;
  height: number;
  /** 原本的 JPEG 檔；其他格式要另外解碼，這裡是在 `sheets` 的第幾頁。 */
  source: ArrayBuffer | number;
  /** 有透明的地方。 */
  clear: boolean;
}
export interface FoundPictures {
  pageCount: number;
  pictures: FoundPicture[];
  /** 每頁放一張還沒解碼的圖片，一個像素是一點。 */
  sheets: ArrayBuffer | null;
}

/** 裝飾用的線條與小圖示，通常不是要拿的圖片。 */
export const isTiny = ({ width, height }: { width: number; height: number }) => Math.min(width, height) < 16 || Math.max(width, height) < 64;

/** 依頁次命名：`報告-p03-1.jpg` 是第 3 頁的第 1 張。 */
export function pictureNames(fileName: string, pictures: ReadonlyArray<{ page: number; type: string }>, pageCount: number): string[] {
  const base = fileName.replace(/\.pdf$/i, '') || 'pdf';
  const counts = new Map<number, number>();
  return pictures.map(({ page, type }) => {
    const count = (counts.get(page) ?? 0) + 1;
    counts.set(page, count);
    return `${base}-p${String(page + 1).padStart(String(pageCount).length, '0')}-${count}.${type === 'image/jpeg' ? 'jpg' : 'png'}`;
  });
}
