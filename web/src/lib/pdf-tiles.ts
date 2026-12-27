import {
  beginText, clip, concatTransformationMatrix, drawObject, endPath, endText, lineTo, moveText, moveTo, popGraphicsState, pushGraphicsState, rectangle,
  setDashPattern, setFillingGrayscaleColor, setFontAndSize, setLineWidth, setStrokingGrayscaleColor, showText, StandardFonts, stroke, type PDFFont, type PDFPage,
} from 'pdf-lib';
import { areaOf } from './pdf-page-box';
import { embedShown, keepNewPages, placeContent } from './pdf-nup';
import { tileName, type PosterPlan, type PosterTile } from './pdf-poster';
import { editPdf } from './pdf-stamp';

/** 要印的一頁（從 0 起算）與它的排法。 */
export interface PosterPage { page: number; plan: PosterPlan }

/** 記號離圖的距離與最長的長度，單位是點。 */
const GAP = 2;
const MARK = 14;

/** 留白處的記號：四個角的裁切線、下一張要對齊的虛線，以及編號。 */
function drawGuides(sheet: PDFPage, font: PDFFont, { margin, overlap, columns, rows, sheet: { height: tall } }: PosterPlan, { row, column, part }: PosterTile, before: string) {
  const length = Math.min(MARK, margin - GAP * 2);
  if (length <= 0) return;
  const [left, right] = [margin, margin + part.width];
  const [top, bottom] = [tall - margin, tall - margin - part.height];
  const mark = (dash: number[], lines: number[][]) => sheet.pushOperators(
    setDashPattern(dash, 0), ...lines.flatMap(([x1, y1, x2, y2]) => [moveTo(x1!, y1!), lineTo(x2!, y2!)]), stroke(),
  );
  const above = (x: number) => [x, top + GAP, x, top + GAP + length];
  const below = (x: number) => [x, bottom - GAP, x, bottom - GAP - length];
  const beside = (y: number) => [left - GAP, y, left - GAP - length, y];
  const after = (y: number) => [right + GAP, y, right + GAP + length, y];
  sheet.pushOperators(pushGraphicsState(), setLineWidth(0.4), setStrokingGrayscaleColor(0.45));
  mark([], [above(left), below(left), above(right), below(right), beside(top), after(top), beside(bottom), after(bottom)]);
  if (overlap && column + 1 < columns) mark([2, 2], [above(right - overlap), below(right - overlap)]);
  if (overlap && row + 1 < rows) mark([2, 2], [beside(bottom + overlap), after(bottom + overlap)]);
  const name = sheet.node.newFontDictionary('Guide', font.ref);
  sheet.pushOperators(
    beginText(), setFillingGrayscaleColor(0.45), setFontAndSize(name, 8), moveText(left + MARK, bottom - GAP - Math.min(margin / 2, 10) - 2),
    showText(font.encodeText(`${before}${tileName({ row, column })}`)), endText(), popGraphicsState(),
  );
}

/** 每一頁放大後分到好幾張紙上。文字與線條維持原樣，不會變成圖片；內容只存一份。 */
export function tilePdf(file: File, posters: readonly PosterPage[], guides: boolean, onProgress: (done: number, total: number) => void) {
  return editPdf(file, async (document, pages) => {
    const formOf = await embedShown(document, pages, posters.map(({ page }) => page));
    const font = await document.embedFont(StandardFonts.Helvetica);
    const total = posters.reduce((sum, { plan }) => sum + plan.tiles.length, 0);
    let done = 0;
    for (const { page, plan } of posters) {
      const { sheet, size, margin } = plan;
      const form = formOf.get(page);
      for (const tile of plan.tiles) {
        if (done++ % 10 === 0) onProgress(done, total);
        const output = document.addPage([sheet.width, sheet.height]);
        const { x, y, width, height } = tile.part;
        const top = sheet.height - margin;
        if (form) {
          const poster = { x: margin - x, y: top + y - size.height, ...size };
          output.pushOperators(
            pushGraphicsState(),
            rectangle(margin, top - height, width, height), clip(), endPath(),
            concatTransformationMatrix(...placeContent(poster, areaOf(pages[page]!), pages[page]!.getRotation().angle)),
            drawObject(output.node.newXObject('Page', form.ref)),
            popGraphicsState(),
          );
        }
        if (guides) drawGuides(output, font, plan, tile, posters.length > 1 ? `p${page + 1}  ` : '');
      }
    }
    await keepNewPages(document, pages.length);
    onProgress(total, total);
  });
}
