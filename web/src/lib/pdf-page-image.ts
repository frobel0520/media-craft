import { PDF_IMAGE_MAX_PIXELS, PDF_IMAGE_MAX_SIDE } from './pdf-limits';

export interface PageImageOptions {
  type: 'image/jpeg' | 'image/png';
  dpi: number;
  /** 0–1，只用在 JPEG。 */
  quality: number;
}

export interface PageImage {
  blob: Blob;
  width: number;
  height: number;
  /** 照指定的解析度會超過單張上限，所以縮小了。 */
  reduced: boolean;
  /** 一點（1/72 吋）是幾個像素。 */
  scale: number;
}

/** PDF 的長度單位是 1/72 英吋。 */
export function pageImageScale(width: number, height: number, dpi: number): { scale: number; reduced: boolean } {
  const wanted = dpi / 72;
  const limit = Math.min(PDF_IMAGE_MAX_SIDE / Math.max(width, height), Math.sqrt(PDF_IMAGE_MAX_PIXELS / (width * height)));
  return { scale: Math.min(wanted, limit), reduced: wanted > limit };
}

/** 頁次補零，檔案才會依頁次排列；只有一頁時不加頁次。 */
export function pageImageName(fileName: string, page: number, pageCount: number, type: PageImageOptions['type']): string {
  const base = fileName.replace(/\.pdf$/i, '') || 'page';
  const number = pageCount > 1 ? `-p${String(page + 1).padStart(String(pageCount).length, '0')}` : '';
  return `${base}${number}.${type === 'image/jpeg' ? 'jpg' : 'png'}`;
}
