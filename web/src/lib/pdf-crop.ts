import type { Box } from './crop-box';
import { shownSize } from './pdf-page-box';
import { boundsOnPage, editPdf } from './pdf-stamp';

/** 改每一頁顯示的範圍。`boxes` 是占頁面的比例，左上角為原點；null 是不裁。頁面的內容、連結與書籤都不動。 */
export function cropPdf(file: File, boxes: ReadonlyArray<Box | null>) {
  return editPdf(file, async (_document, pages) => {
    for (const [index, box] of boxes.entries()) {
      if (!box) continue;
      const page = pages[index];
      const sheet = shownSize(page);
      const { x, y, width, height } = boundsOnPage({
        x: (box.x + box.width / 2) * sheet.width, y: (box.y + box.height / 2) * sheet.height,
        width: box.width * sheet.width, height: box.height * sheet.height,
      }, page);
      page.setCropBox(x, y, width, height);
    }
  });
}
