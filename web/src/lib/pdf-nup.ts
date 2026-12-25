import {
  concatTransformationMatrix, drawObject, PDFName, popGraphicsState, pushGraphicsState, rectangle, setLineWidth, setStrokingGrayscaleColor, stroke,
  type PDFPage,
} from 'pdf-lib';
import type { Box } from './crop-box';
import { keepKeys } from './pdf-resources';
import { fitInside, type SheetPlan } from './pdf-sheets';
import { areaOf, shownSize } from './pdf-page-box';
import { editPdf } from './pdf-stamp';
import { dropUnused, EveryName } from './pdf-unused';
import { drawAnnotations } from './pdf-widgets';

/** 書籤、連結的目的地與表單都指向原本的頁面，頁面沒有了就不能留。圖層要留，隱藏的才不會跑出來。 */
const CATALOG_KEYS = new Set(['Type', 'Pages', 'Version', 'Extensions', 'ViewerPreferences', 'Lang', 'OCProperties', 'OutputIntents'].map((key) => PDFName.of(key)));

type Matrix = [number, number, number, number, number, number];

/**
 * 把還沒旋轉的頁面內容放進紙上的一塊地方，轉成看起來正的方向。
 * 紙上的位置以左下角為原點，長寬比和頁面顯示的一樣。
 */
export function placeContent({ x, y, width }: Box, area: Box, rotation: number): Matrix {
  const turn = rotation % 90 ? 0 : ((rotation % 360) + 360) % 360;
  const [right, top] = [area.x + area.width, area.y + area.height];
  const scale = turn % 180 ? width / area.height : width / area.width;
  return ({
    0: [scale, 0, 0, scale, x - scale * area.x, y - scale * area.y],
    90: [0, -scale, scale, 0, x - scale * area.y, y + scale * right],
    180: [-scale, 0, 0, -scale, x + scale * right, y + scale * top],
    270: [0, scale, -scale, 0, x + scale * top, y - scale * area.x],
  } as Record<number, Matrix>)[turn];
}

/** 把好幾頁排在同一張紙上。文字與線條維持原樣，不會變成圖片。 */
export function sheetPdf(file: File, { sheet, cells, sheets, border }: SheetPlan, onProgress: (done: number, total: number) => void) {
  return editPdf(file, async (document, pages) => {
    const wanted = [...new Set(sheets.flat())].filter((index): index is number => index !== null);
    for (const index of wanted) drawAnnotations(pages[index]);
    // 完全空白的頁面沒有內容可以放。
    const drawn = wanted.filter((index) => (pages[index].node.normalizedEntries().Contents?.size() ?? 0) > 0);
    const forms = await document.embedPages(
      drawn.map((index) => pages[index]),
      drawn.map((index) => {
        const { x, y, width, height } = areaOf(pages[index]);
        return { left: x, bottom: y, right: x + width, top: y + height };
      }),
      drawn.map(() => [1, 0, 0, 1, 0, 0]),
    );
    const formOf = new Map(drawn.map((index, at) => [index, forms[at]]));

    for (const [done, slots] of sheets.entries()) {
      if (done % 10 === 0) onProgress(done, sheets.length);
      const output = document.addPage([sheet.width, sheet.height]);
      const names = new Map<number, PDFName>();
      for (const [at, index] of slots.entries()) {
        if (index === null) continue;
        const box = fitInside(cells[at], shownSize(pages[index]));
        const place = { ...box, y: sheet.height - box.y - box.height };
        const form = formOf.get(index);
        if (form) {
          if (!names.has(index)) names.set(index, output.node.newXObject('Page', form.ref));
          output.pushOperators(
            pushGraphicsState(),
            concatTransformationMatrix(...placeContent(place, areaOf(pages[index]), pages[index].getRotation().angle)),
            drawObject(names.get(index)!),
            popGraphicsState(),
          );
        }
        if (border) outline(output, place);
      }
    }
    // 內容要先寫進新的頁面，才能拿掉原本的。
    await document.flush();
    for (let left = pages.length; left > 0; left--) document.removePage(left - 1);
    keepKeys(document.catalog, CATALOG_KEYS);
    dropUnused(document, () => new EveryName());
    onProgress(sheets.length, sheets.length);
  });
}

function outline(page: PDFPage, { x, y, width, height }: Box) {
  page.pushOperators(
    pushGraphicsState(), setLineWidth(0.5), setStrokingGrayscaleColor(0.6), rectangle(x, y, width, height), stroke(), popGraphicsState(),
  );
}
