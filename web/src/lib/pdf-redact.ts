import {
  decodePDFRawStream, PDFArray, PDFDict, PDFFlateStream, PDFName, PDFRawStream, PDFRef, PDFStream,
  type PDFContext, type PDFDocument, type PDFObject, type PDFPage,
} from 'pdf-lib';
import { PdfProblem } from './pdf-files';
import { editPdf, shownSize, stampPage } from './pdf-stamp';

/** 塗黑後的一頁：`image` 是整頁的 JPEG，黑塊已經畫在上面。 */
export type PdfRedactedPage = { page: number; image: ArrayBuffer };

const name = (value: string) => PDFName.of(value);
const names = (...values: string[]) => new Set(values.map(name));

const RESOURCES = name('Resources');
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
/** 頁面用名稱取用的資源。很多軟體讓所有頁面共用同一份清單，沒用到的名稱可能就是被塗黑那一頁的圖片。 */
const NAMED_RESOURCES = names('XObject', 'Font', 'ExtGState', 'Pattern', 'Shading', 'Properties');

function keepKeys(dict: PDFDict, allowed: ReadonlySet<PDFName>) {
  for (const key of dict.keys()) if (!allowed.has(key)) dict.delete(key);
}

/** 內容裡出現過的名稱，例如 `/Im1 Do` 的 Im1。 */
function namesIn(holder: PDFObject, context: PDFContext): Set<PDFName> {
  const listOf = (value: PDFObject | undefined): PDFObject[] => {
    const found = value && context.lookup(value);
    if (found instanceof PDFArray) return found.asArray();
    return found ? [found] : [];
  };
  let streams: PDFObject[] = [holder];
  if (holder instanceof PDFDict) {
    const glyphs = holder.lookup(name('CharProcs'));
    streams = glyphs instanceof PDFDict ? glyphs.values() : listOf(holder.get(name('Contents')));
  }
  const found = new Set<PDFName>();
  for (const entry of streams) {
    const stream = context.lookup(entry);
    if (!(stream instanceof PDFStream)) continue;
    let bytes: Uint8Array;
    try {
      bytes = stream instanceof PDFFlateStream ? stream.getUnencodedContents() : decodePDFRawStream(stream as PDFRawStream).decode();
    } catch {
      throw new PdfProblem('有頁面的內容無法檢查，不能確定被塗黑的部分已經移除，所以沒有輸出');
    }
    for (const [, token] of new TextDecoder('latin1').decode(bytes).matchAll(/\/([^\s/<>[\](){}%]+)/g)) found.add(name(token));
  }
  return found;
}

/** 沒有自己的資源清單，用的是頁面的清單。 */
function borrowsResources(target: PDFObject | undefined): target is PDFDict | PDFStream {
  const dict = target instanceof PDFStream ? target.dict : target;
  return dict instanceof PDFDict && !dict.has(RESOURCES)
    && (dict.lookup(name('Subtype')) === name('Form') || dict.has(name('CharProcs')) || (target instanceof PDFStream && dict.has(name('PatternType'))));
}

/** 從文件根部走一遍，找出真正用到的物件，並從資源清單拿掉沒有頁面用到的名稱。 */
function findUsed(context: PDFContext, root: PDFObject): Set<PDFRef> {
  const used = new Set<PDFRef>();
  const visited = new Set<PDFRef>();
  const pending: PDFObject[] = [root];
  /** 每份資源清單裡用到的名稱。 */
  const needed = new Map<PDFDict, Set<PDFName>>();
  /** 標記為要留下，但只看裡面用得到的部分。 */
  const open = (value: PDFObject | undefined) => {
    if (value instanceof PDFRef) used.add(value);
    return value && context.lookup(value);
  };
  const isStructure = (value: PDFObject | undefined) => (
    value instanceof PDFDict && names('StructElem', 'StructTreeRoot').has(value.lookup(name('Type')) as PDFName)
  );

  const visitResources = (entry: PDFObject | undefined, wanted: Set<PDFName>) => {
    const resources = open(entry);
    if (!(resources instanceof PDFDict)) return;
    const waiting: Array<{ group: PDFDict; key: PDFName; value: PDFObject }> = [];
    for (const [category, value] of resources.entries()) {
      if (!NAMED_RESOURCES.has(category)) pending.push(value);
      else {
        const group = open(value);
        if (!(group instanceof PDFDict)) continue;
        if (!needed.has(group)) needed.set(group, new Set());
        for (const [key, each] of group.entries()) waiting.push({ group, key, value: each });
      }
    }
    for (let more = true; more;) {
      more = false;
      for (let at = waiting.length - 1; at >= 0; at--) {
        const { group, key, value } = waiting[at];
        if (!wanted.has(key)) continue;
        waiting.splice(at, 1);
        more = true;
        pending.push(value);
        needed.get(group)!.add(key);
        const target = context.lookup(value);
        if (borrowsResources(target)) for (const each of namesIn(target, context)) wanted.add(each);
      }
    }
  };

  while (pending.length) {
    let value: PDFObject | undefined = pending.pop();
    if (value instanceof PDFRef) {
      const target = context.lookup(value);
      if (visited.has(value) || isStructure(target)) continue;
      visited.add(value);
      used.add(value);
      value = target;
    }
    if (value instanceof PDFArray) for (const item of value.asArray()) pending.push(item);
    const dict = value instanceof PDFStream ? value.dict : value;
    if (!(dict instanceof PDFDict) || isStructure(dict)) continue;
    for (const [key, entry] of dict.entries()) if (key !== RESOURCES) pending.push(entry);
    if (dict.has(RESOURCES)) visitResources(dict.get(RESOURCES), namesIn(value!, context));
  }
  for (const [group, wanted] of needed) keepKeys(group, wanted);
  return used;
}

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
    // 存檔時會寫出所有物件，包括已經沒有人用的，所以要自己刪掉。
    const used = findUsed(context, context.trailerInfo.Root!);
    for (const [ref] of context.enumerateIndirectObjects()) if (!used.has(ref)) context.delete(ref);
  });
}
