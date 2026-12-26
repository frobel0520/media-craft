import { PDFArray, PDFDict, PDFName, PDFRef, type PDFDocument, type PDFObject } from 'pdf-lib';
import { fixField, formOf, type FieldPainter } from './pdf-field';
import type { PdfFlattenOptions } from './pdf-limits';
import { editPdf } from './pdf-stamp';
import { dropUnreachable } from './pdf-unused';
import { appearanceOf, drawAppearance, isMarkup, isWidget, kindOf, listAnnotations, shownRect } from './pdf-widgets';

const name = (value: string) => PDFName.of(value);
/** 有外觀才能畫到頁面上；隱藏的本來就看不到，不用畫。 */
const isBare = (annotation: PDFDict) => shownRect(annotation) !== null && !appearanceOf(annotation);

export function countAnnotations(document: PDFDocument) {
  const all = document.getPages().flatMap((page) => listAnnotations(page).map(({ dict }) => dict));
  const notes = all.filter(isMarkup);
  return { fields: all.filter(isWidget).length, notes: notes.length, bare: notes.filter(isBare).length };
}

/** 表單拿掉以後，計算欄位的程式與閱讀器的特殊權限都沒有用了，留著會跳出錯誤。 */
function dropForm(document: PDFDocument) {
  const { catalog, context } = document;
  const visit = (entry: PDFObject, depth: number) => {
    const dict = context.lookup(entry);
    if (!(dict instanceof PDFDict) || depth > 50) return;
    const kids = dict.lookup(name('Kids'));
    // 頁面的註解清單、文件結構都可能連到欄位；直接刪掉，內容才不會留在檔案裡。
    if (entry instanceof PDFRef) context.delete(entry);
    if (kids instanceof PDFArray) for (const kid of kids.asArray()) visit(kid, depth + 1);
  };
  const fields = formOf(document)?.lookup(name('Fields'));
  if (fields instanceof PDFArray) for (const entry of fields.asArray()) visit(entry, 0);
  const names = catalog.lookup(name('Names'));
  if (names instanceof PDFDict) names.delete(name('JavaScript'));
  const opening = catalog.lookup(name('OpenAction'));
  if (opening instanceof PDFDict && opening.lookup(name('S')) === name('JavaScript')) catalog.delete(name('OpenAction'));
  for (const key of ['AcroForm', 'AA', 'Perms', 'NeedsRendering']) catalog.delete(name(key));
}

/** 把表單欄位與註解畫成頁面的內容，看起來一樣，但不能再改。 */
export function flattenPdf(file: File, { fields, notes }: PdfFlattenOptions, paint?: FieldPainter) {
  return editPdf(file, async (document, pages) => {
    const { context } = document;
    const form = formOf(document);
    const settled = new Set<PDFObject>();
    for (const page of pages) {
      const all = listAnnotations(page);
      for (const { entry, dict } of all) {
        if (fields && isWidget(dict)) await fixField(page, dict, form, paint);
        else if (notes !== 'keep' && isMarkup(dict)) {
          const rect = notes === 'fix' && shownRect(dict);
          const look = rect && appearanceOf(dict);
          // 沒有存下外觀的註解畫不出來，留著比不見好。
          if (rect && !look) continue;
          if (rect && look) drawAppearance(page, look, rect);
        } else continue;
        settled.add(entry);
      }
      const left = all.filter(({ entry, dict }) => {
        const owner = kindOf(dict) === name('Popup') ? dict.get(name('Parent')) : undefined;
        if (owner && settled.has(owner)) settled.add(entry);
        return !settled.has(entry);
      });
      if (left.length === all.length) continue;
      if (left.length) page.node.set(name('Annots'), context.obj(left.map(({ entry }) => entry)));
      else page.node.delete(name('Annots'));
      if (fields) page.node.delete(name('AA'));
    }
    if (fields) dropForm(document);
    for (const entry of settled) if (entry instanceof PDFRef) context.delete(entry);
    dropUnreachable(document);
  });
}
