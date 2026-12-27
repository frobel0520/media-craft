import type { PDFPage } from 'pdf-lib';
import type { Box, Size } from './crop-box';

export const normalize = ({ x, y, width, height }: Box): Box => ({
  x: Math.min(x, x + width), y: Math.min(y, y + height), width: Math.abs(width), height: Math.abs(height),
});

/** 頁面實際顯示的範圍：裁切框與紙張重疊的部分，和預覽的算法一致。 */
export function visibleArea(crop: Box, media: Box): Box {
  const a = normalize(crop);
  const b = normalize(media);
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : b;
}

/** 頁面顯示的範圍，用還沒旋轉的 PDF 座標。 */
export const areaOf = (page: PDFPage) => visibleArea(page.getCropBox(), page.getMediaBox());

/** A3 的短邊。 */
const LARGE_PAGE = 842;

/** 比 A3 大的頁面多半是照片轉成的，加上去的字與章要跟著放大幾倍才看得到。 */
export const pageScale = ({ width, height }: Size) => Math.max(1, Math.min(width, height) / LARGE_PAGE);

/** 頁面在畫面上的大小，單位是點。 */
export function shownSize(page: PDFPage): Size {
  const { width, height } = areaOf(page);
  return Math.abs(page.getRotation().angle % 180) === 90 ? { width: height, height: width } : { width, height };
}
