import {
  concatTransformationMatrix, drawObject, PDFDict, PDFStream, popGraphicsState, pushGraphicsState, StandardFonts, rgb, BlendMode,
  type PDFImage, type PDFPage,
} from 'pdf-lib';
import type { PageMark } from './pdf-compare';
import { packLayers, unpackLayers } from './pdf-layers';
import { embedShown, keepNewPages, placeContent } from './pdf-nup';
import { areaOf, shownSize } from './pdf-page-box';
import { RESOURCES } from './pdf-resources';
import { editPdf, loadPdf } from './pdf-stamp';

export interface PdfSide { page: number; marks: PageMark[] }
/** 一張紙左邊放舊的、右邊放新的；沒有對應的頁面時是 null。 */
export interface PdfSideBySide {
  sheets: Array<{ old: PdfSide | null; new: PdfSide | null }>;
  /** 畫成 PNG 的說明文字，因為標準字型沒有中文。 */
  labels: { old: ArrayBuffer; new: ArrayBuffer; missing: ArrayBuffer };
}

const [GAP, TITLE] = [18, 26];
/** 說明文字的高度，單位是點。 */
const LABEL = 12;
const LOOKS = {
  old: { fill: rgb(1, 0.78, 0.76), line: rgb(0.77, 0.13, 0.12) },
  new: { fill: rgb(0.74, 0.93, 0.78), line: rgb(0.07, 0.45, 0.2) },
};

/** 把兩份的頁面左右放在一起，標出不同的地方。文字與線條維持原樣，不會變成圖片。 */
export function sideBySidePdf(file: File, other: File, { sheets, labels }: PdfSideBySide, onProgress: (done: number, total: number) => void) {
  return editPdf(file, async (document, oldPages) => {
    const added = await loadPdf(other);
    const newPages = added.getPages();
    const wanted = (side: 'old' | 'new') => [...new Set(sheets.flatMap((sheet) => (sheet[side] ? [sheet[side].page] : [])))];
    // 舊的那一份是直接修改，設定都在；新的要把圖層的設定帶過來，隱藏的才不會跑出來。
    packLayers(added, wanted('new').map((index) => newPages[index]!.node.normalizedEntries().Resources));
    const sides = {
      old: { pages: oldPages, forms: await embedShown(document, oldPages, wanted('old')), label: await document.embedPng(labels.old) },
      new: { pages: newPages, forms: await embedShown(document, newPages, wanted('new')), label: await document.embedPng(labels.new) },
    };
    const missing = await document.embedPng(labels.missing);
    const digits = await document.embedFont(StandardFonts.Helvetica);

    for (const [done, sheet] of sheets.entries()) {
      if (done % 10 === 0) onProgress(done, sheets.length);
      const sizes = (['old', 'new'] as const).map((side) => (sheet[side] ? shownSize(sides[side].pages[sheet[side].page]) : null));
      const [left, right] = [sizes[0] ?? sizes[1]!, sizes[1] ?? sizes[0]!];
      const height = Math.max(left.height, right.height) + TITLE + GAP * 2;
      const output = document.addPage([left.width + right.width + GAP * 3, height]);
      for (const [side, x, size] of [['old', GAP, left], ['new', left.width + GAP * 2, right]] as const) {
        const top = height - GAP - TITLE;
        const { pages, forms, label } = sides[side];
        const number = sheet[side] ? `${sheet[side].page + 1} / ${pages.length}` : '';
        const room = size.width - digits.widthOfTextAtSize(number, 10) - 12;
        drawLabel(output, label, x, top + 9, room);
        output.drawText(number, { x: x + size.width - digits.widthOfTextAtSize(number, 10), y: top + 11, size: 10, font: digits, color: rgb(0.35, 0.35, 0.35) });
        const bottom = top - size.height;
        const here = sheet[side];
        if (here) {
          const page = pages[here.page];
          const form = forms.get(here.page);
          if (form) {
            output.pushOperators(
              pushGraphicsState(),
              concatTransformationMatrix(...placeContent({ x, y: bottom, ...size }, areaOf(page), page.getRotation().angle)),
              drawObject(output.node.newXObject('Page', form.ref)),
              popGraphicsState(),
            );
          }
          for (const { box, caret } of here.marks) {
            output.drawRectangle({
              x: x + box.x, y: top - box.y - box.height, width: box.width, height: box.height, blendMode: BlendMode.Multiply,
              color: caret ? LOOKS[side].line : LOOKS[side].fill, borderColor: LOOKS[side].line, borderWidth: caret ? 0.8 : 0.5,
            });
          }
        } else drawLabel(output, missing, x + 12, top - 12 - LABEL, size.width - 24);
        output.drawRectangle({ x, y: bottom, ...size, borderColor: rgb(0.6, 0.6, 0.6), borderWidth: 0.5 });
      }
    }
    await document.flush();
    unpackLayers(document, [...sides.new.forms.values()].map(({ ref }) => document.context.lookup(ref, PDFStream).dict.lookup(RESOURCES, PDFDict)));
    await keepNewPages(document, oldPages.length);
    onProgress(sheets.length, sheets.length);
  });
}

function drawLabel(page: PDFPage, image: PDFImage, x: number, y: number, room: number) {
  const scale = Math.min(LABEL / image.height, room / image.width);
  page.drawImage(image, { x, y, width: image.width * scale, height: image.height * scale });
}
