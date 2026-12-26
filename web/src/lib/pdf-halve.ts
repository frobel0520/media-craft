import { PDFArray, PDFDict, PDFName, PDFNumber, PDFPage, type PDFDocument, type PDFObject, type PDFPageLeaf } from 'pdf-lib';
import type { Box } from './crop-box';
import type { PdfFoldPlan } from './pdf-fold';
import { shownSize } from './pdf-page-box';
import { boundsOnPage, editPdf } from './pdf-stamp';

const INHERITED = ['Resources', 'MediaBox', 'CropBox', 'Rotate'].map((name) => PDFName.of(name));
const ANNOTS = PDFName.of('Annots');

/** 同一頁再放一次，內容與圖片共用，檔案不會變大。 */
function repeatPage(document: PDFDocument, page: PDFPage, index: number): PDFPage {
  const { context } = document;
  const leaf = page.node.clone(context) as PDFPageLeaf;
  for (const name of INHERITED) {
    const value = page.node.getInheritableAttribute(name);
    if (value) leaf.set(name, value);
  }
  // 朗讀用的結構與縮圖只能對到一頁。
  for (const name of ['StructParents', 'Thumb', 'B']) leaf.delete(PDFName.of(name));
  const repeated = PDFPage.of(leaf, context.register(leaf), document);
  document.insertPage(index, repeated);
  return repeated;
}

function show(page: PDFPage, { x, y, width, height }: Box) {
  for (const name of ['TrimBox', 'BleedBox', 'ArtBox', 'Thumb']) page.node.delete(PDFName.of(name));
  // 兩種框都改，只看紙張大小的軟體才會照著顯示。
  page.setMediaBox(x, y, width, height);
  page.setCropBox(x, y, width, height);
}

/** 連結、表單與註解跟著它所在的那一半。 */
function shareAnnotations(document: PDFDocument, pages: readonly PDFPage[], boxes: readonly Box[]) {
  const listed = pages[0]!.node.lookupMaybe(ANNOTS, PDFArray);
  if (!listed) return;
  const lists: PDFObject[][] = pages.map(() => []);
  for (let at = 0; at < listed.size(); at++) {
    const annotation = listed.lookupMaybe(at, PDFDict);
    const corners = annotation?.lookupMaybe(PDFName.of('Rect'), PDFArray)?.asArray().map((value) => document.context.lookupMaybe(value, PDFNumber)?.asNumber() ?? 0) ?? [];
    const [x, y] = [((corners[0] ?? 0) + (corners[2] ?? 0)) / 2, ((corners[1] ?? 0) + (corners[3] ?? 0)) / 2];
    const inside = boxes.findIndex((box) => x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height);
    const half = Math.max(0, inside);
    if (annotation?.has(PDFName.of('P'))) annotation.set(PDFName.of('P'), pages[half]!.ref);
    lists[half]!.push(listed.get(at));
  }
  pages.forEach((page, half) => page.node.set(ANNOTS, document.context.obj(lists[half]!)));
}

/** 把一頁裡的兩頁分開。頁面內容不重新壓縮，也不會變模糊。 */
export function halvePdf(file: File, { way, first, cuts }: PdfFoldPlan) {
  return editPdf(file, async (document, pages) => {
    // 從後面開始，前面的頁次才不會變。
    for (let index = pages.length - 1; index >= 0; index--) {
      const cut = cuts[index];
      if (cut === null || cut === undefined) continue;
      const page = pages[index]!;
      const { width, height } = shownSize(page);
      const halves = [[0, cut], [cut, 1]].map(([from, to]) => {
        const [middle, part] = [(from! + to!) / 2, to! - from!];
        return boundsOnPage(way === 'across'
          ? { x: middle * width, y: height / 2, width: part * width, height }
          : { x: width / 2, y: middle * height, width, height: part * height }, page);
      });
      if (first === 'end') halves.reverse();
      const both = [page, repeatPage(document, page, index + 1)];
      shareAnnotations(document, both, halves);
      both.forEach((half, at) => show(half, halves[at]!));
    }
  });
}
