import {
  concatTransformationMatrix, drawObject, PDFArray, PDFDict, PDFName, PDFNumber, PDFRef, PDFStream, popGraphicsState, pushGraphicsState,
  type PDFDocument, type PDFObject, type PDFPage,
} from 'pdf-lib';
import type { Box } from './crop-box';

const name = (value: string) => PDFName.of(value);

/** 頁面上的註解、連結與表單欄位；`entry` 是清單裡的寫法，多半是編號。 */
export function listAnnotations(page: PDFPage): Array<{ entry: PDFObject; dict: PDFDict }> {
  const list = page.node.lookup(name('Annots'));
  return (list instanceof PDFArray ? list.asArray() : []).flatMap((entry) => {
    const dict = page.doc.context.lookup(entry);
    return dict instanceof PDFDict ? [{ entry, dict }] : [];
  });
}

/** 使用者加在頁面上的註解。連結、附件與影片不在裡面。 */
const MARKUPS = new Set([
  'Text', 'FreeText', 'Line', 'Square', 'Circle', 'Polygon', 'PolyLine', 'Highlight', 'Underline', 'Squiggly', 'StrikeOut', 'Stamp', 'Caret', 'Ink', 'Redact',
].map(name));

export const kindOf = (annotation: PDFDict) => annotation.lookup(name('Subtype'));
export const isMarkup = (annotation: PDFDict) => MARKUPS.has(kindOf(annotation) as PDFName);
export const isWidget = (annotation: PDFDict) => kindOf(annotation) === name('Widget');

/** 欄位的設定可以寫在自己身上、上層，或整份表單。 */
export function inherited(field: PDFDict, key: string, form?: PDFDict): PDFObject | undefined {
  let at: PDFObject | undefined = field;
  for (let depth = 0; at instanceof PDFDict && depth < 50; depth++) {
    const value = at.lookup(name(key));
    if (value) return value;
    at = at.lookup(name('Parent'));
  }
  return form?.lookup(name(key));
}

const numbers = (value: PDFObject | undefined, count: number): number[] | null => {
  const list = value instanceof PDFArray ? value.asArray().map((_, index) => value.lookup(index)) : [];
  return list.length === count && list.every((item) => item instanceof PDFNumber) ? list.map((item) => (item as PDFNumber).asNumber()) : null;
};

const toBox = ([a, b, c, d]: number[]): Box => ({ x: Math.min(a, c), y: Math.min(b, d), width: Math.abs(c - a), height: Math.abs(d - b) });

function overlap(a: Box, b: Box): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? (width * height) / Math.min(a.width * a.height, b.width * b.height) : 0;
}

/** 欄位目前的外觀；勾選方塊有好幾種，取現在的狀態。 */
export function appearanceOf(widget: PDFDict): PDFRef | null {
  const looks = widget.lookup(name('AP'));
  if (!(looks instanceof PDFDict)) return null;
  const normal = looks.lookup(name('N'));
  const state = widget.lookup(name('AS'));
  const holder = normal instanceof PDFDict && state instanceof PDFName ? normal : looks;
  const entry = holder === looks ? looks.get(name('N')) : holder.get(state as PDFName);
  return entry instanceof PDFRef && widget.context.lookup(entry) instanceof PDFStream ? entry : null;
}

/** 把外觀畫進頁面，位置和閱讀器顯示的一樣（PDF 32000-1 §12.5.5）。 */
export function drawAppearance(page: PDFPage, look: PDFRef, rect: Box) {
  const { dict } = page.doc.context.lookup(look) as PDFStream;
  const bounds = numbers(dict.lookup(name('BBox')), 4) ?? [0, 0, rect.width, rect.height];
  const [a, b, c, d, e, f] = numbers(dict.lookup(name('Matrix')), 6) ?? [1, 0, 0, 1, 0, 0];
  const corners = [[bounds[0], bounds[1]], [bounds[2], bounds[1]], [bounds[0], bounds[3]], [bounds[2], bounds[3]]]
    .map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
  const [across, down] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
  const from = toBox([Math.min(...across), Math.min(...down), Math.max(...across), Math.max(...down)]);
  if (!from.width || !from.height) return;
  const [scaleX, scaleY] = [rect.width / from.width, rect.height / from.height];
  dict.set(name('Type'), name('XObject'));
  dict.set(name('Subtype'), name('Form'));
  page.pushOperators(
    pushGraphicsState(),
    concatTransformationMatrix(scaleX, 0, 0, scaleY, rect.x - from.x * scaleX, rect.y - from.y * scaleY),
    drawObject(page.node.newXObject('Field', look)),
    popGraphicsState(),
  );
}

/** 註解或欄位的位置；隱藏的不會擋住別的內容，也不能讓它顯示出來，回傳 null。 */
export function shownRect(annotation: PDFDict): Box | null {
  const flags = annotation.lookup(name('F'));
  const corners = numbers(annotation.lookup(name('Rect')), 4);
  return !corners || (flags instanceof PDFNumber && flags.asNumber() & 0b100010) ? null : toBox(corners);
}

/** 把表單欄位、簽名、螢光筆等註解畫成頁面的內容。註解本身留著，由呼叫端處理。 */
export function drawAnnotations(page: PDFPage) {
  const annotations = page.node.lookup(name('Annots'));
  if (!(annotations instanceof PDFArray)) return;
  for (const entry of annotations.asArray()) {
    const annotation = page.doc.context.lookup(entry);
    if (!(annotation instanceof PDFDict) || kindOf(annotation) === name('Popup')) continue;
    const rect = shownRect(annotation);
    const look = rect && appearanceOf(annotation);
    if (look) drawAppearance(page, look, rect);
  }
}

/** 從表單拿掉一個欄位；上層沒有其他欄位時一併拿掉。 */
function removeField(document: PDFDocument, entry: PDFObject) {
  const { context, catalog } = document;
  let at = entry;
  for (let depth = 0; depth < 50; depth++) {
    const dict = context.lookup(at);
    const parent = dict instanceof PDFDict ? dict.get(name('Parent')) : undefined;
    const holder = parent ? context.lookup(parent) : catalog.lookup(name('AcroForm'));
    if (!(holder instanceof PDFDict)) return;
    const key = name(parent ? 'Kids' : 'Fields');
    const list = holder.lookup(key);
    if (!(list instanceof PDFArray)) return;
    const left = list.asArray().filter((item) => item !== at);
    holder.set(key, context.obj(left));
    if (left.length || !parent) return;
    at = parent;
  }
}

/**
 * 蓋到的表單欄位變成固定的內容。閱讀器會把欄位畫在頁面內容上面，
 * 不這樣做的話，欄位有底色時會擋住剛蓋上去的字。`places` 是 PDF 座標。
 */
export function settleWidgets(document: PDFDocument, page: PDFPage, places: readonly Box[]) {
  const annotations = page.node.lookup(name('Annots'));
  if (!(annotations instanceof PDFArray)) return;
  const settled = new Set<PDFObject>();
  for (const entry of annotations.asArray()) {
    const widget = document.context.lookup(entry);
    if (!(widget instanceof PDFDict) || !isWidget(widget)) continue;
    const rect = shownRect(widget);
    if (!rect || !places.some((place) => overlap(place, rect) > 0.2)) continue;
    const look = appearanceOf(widget);
    if (look) drawAppearance(page, look, rect);
    settled.add(entry);
  }
  if (!settled.size) return;
  page.node.set(name('Annots'), document.context.obj(annotations.asArray().filter((entry) => !settled.has(entry))));
  for (const entry of settled) removeField(document, entry);
  // 有些軟體優先顯示另一份 XFA 表單，那一份不會有剛填的內容。
  const form = document.catalog.lookup(name('AcroForm'));
  if (form instanceof PDFDict) form.delete(name('XFA'));
}
