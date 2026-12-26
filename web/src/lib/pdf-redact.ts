import {
  PDFArray, PDFDict, PDFName,
  type PDFContext, type PDFDocument, type PDFObject, type PDFPage,
} from 'pdf-lib';
import { PdfProblem } from './pdf-problem';
import { keepKeys } from './pdf-resources';
import { shownSize } from './pdf-page-box';
import { editPdf, stampPage } from './pdf-stamp';
import { dropUnused } from './pdf-unused';

/** 塗黑後的一頁：`image` 是整頁的 JPEG，黑塊已經畫在上面。 */
export type PdfRedactedPage = { page: number; image: ArrayBuffer };

const name = (value: string) => PDFName.of(value);
const names = (...values: string[]) => new Set(values.map(name));

/**
 * 只留下顯示文件需要的項目，其他一律拿掉。書籤、附件、結構文字與編輯軟體的私有資料都可能藏著被塗黑的內容，
 * 列出要留的比列出要刪的安全。
 */
const CATALOG_KEYS = names('Type', 'Pages', 'Version', 'Extensions', 'PageLabels', 'PageLayout', 'ViewerPreferences', 'Lang', 'OCProperties', 'OutputIntents', 'AcroForm');
const PAGE_KEYS = names(
  'Type', 'Parent', 'MediaBox', 'CropBox', 'BleedBox', 'TrimBox', 'ArtBox', 'Rotate', 'UserUnit', 'Contents', 'Resources', 'Annots', 'Group', 'Tabs',
);
const PAGE_TREE_KEYS = names('Type', 'Parent', 'Kids', 'Count');
const FORM_KEYS = names('Fields', 'DA', 'Q', 'NeedAppearances');
const INHERITED_KEYS = ['Resources', 'MediaBox', 'CropBox', 'Rotate'].map(name);

/** 只留下畫面上還看得到的表單欄位。填寫的內容存在欄位裡，不在頁面上。 */
function keepVisibleFields(catalog: PDFDict, pages: readonly PDFPage[], context: PDFContext) {
  const visible = new Set<PDFObject>();
  const tops = new Set<PDFObject>();
  for (const { node } of pages) {
    const annotations = node.lookup(name('Annots'));
    if (!(annotations instanceof PDFArray)) continue;
    for (const entry of annotations.asArray()) {
      visible.add(entry);
      let top = entry;
      for (let depth = 0; depth < 50; depth++) {
        const dict = context.lookup(top);
        const parent = dict instanceof PDFDict ? dict.get(name('Parent')) : undefined;
        if (!parent) break;
        top = parent;
      }
      tops.add(top);
    }
  }
  const checked = new Map<PDFObject, boolean>();
  const keep = (entry: PDFObject): boolean => {
    const known = checked.get(entry);
    if (known !== undefined) return known;
    checked.set(entry, false);
    const dict = context.lookup(entry);
    const kids = dict instanceof PDFDict ? dict.lookup(name('Kids')) : undefined;
    let kept = visible.has(entry);
    if (kids instanceof PDFArray) {
      const left = kids.asArray().filter(keep);
      (dict as PDFDict).set(name('Kids'), context.obj(left));
      kept = left.length > 0;
    }
    checked.set(entry, kept);
    return kept;
  };
  for (const top of tops) keep(top);

  const form = catalog.lookup(name('AcroForm'));
  const fields = form instanceof PDFDict ? form.lookup(name('Fields')) : undefined;
  const left = fields instanceof PDFArray ? fields.asArray().filter(keep) : [];
  if (!(form instanceof PDFDict) || !left.length) {
    // 沒有欄位了，表單的字型也不能留，裡面記著填寫時用過的字。
    catalog.delete(name('AcroForm'));
    return;
  }
  const defaults = form.lookup(name('DR'));
  keepKeys(form, FORM_KEYS);
  form.set(name('Fields'), context.obj(left));
  // 預設資源只留字型；有的軟體直接指向頁面共用的那一份清單。
  const fonts = defaults instanceof PDFDict ? defaults.get(name('Font')) : undefined;
  if (fonts) form.set(name('DR'), context.obj({ Font: fonts }));
}

/** 塗黑的頁面換成圖片，並把原本的內容從檔案裡刪掉。 */
export function redactPdf(file: File, redactions: readonly PdfRedactedPage[]) {
  return editPdf(file, async (document: PDFDocument, pages) => {
    const { context, catalog } = document;
    const redacted = new Set(redactions.map(({ page }) => pages[page]));
    const kept = pages.filter((page) => !redacted.has(page));
    for (const { node } of pages) {
      for (const key of INHERITED_KEYS) {
        const value = node.getInheritableAttribute(key);
        if (value) node.set(key, value);
      }
    }
    for (const { node } of kept) keepKeys(node, PAGE_KEYS);
    keepVisibleFields(catalog, kept, context);

    for (const { page: index, image } of redactions) {
      const page = pages[index];
      const { width, height } = shownSize(page);
      // 沿用同一個頁面物件，其他頁連到這一頁的連結才不會斷。
      keepKeys(page.node, names('Type', 'Parent', 'UserUnit'));
      page.node.set(name('MediaBox'), context.obj([0, 0, width, height]));
      stampPage(page, await document.embedJpg(image), [{ x: width / 2, y: height / 2, width, height }]);
    }
    await document.flush();

    keepKeys(catalog, CATALOG_KEYS);
    for (const [, object] of context.enumerateIndirectObjects()) {
      if (object instanceof PDFDict && object.lookup(name('Type')) === name('Pages')) keepKeys(object, PAGE_TREE_KEYS);
    }
    context.trailerInfo.Info = undefined;
    context.trailerInfo.ID = undefined;
    dropUnused(document, () => {
      throw new PdfProblem('有頁面的內容無法檢查，不能確定被塗黑的部分已經移除，所以沒有輸出');
    });
  });
}
