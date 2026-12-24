import {
  decodePDFRawStream, PDFArray, PDFDict, PDFFlateStream, PDFName, PDFStream,
  type PDFContext, type PDFObject, type PDFPageLeaf, type PDFRawStream,
} from 'pdf-lib';

const name = (value: string) => PDFName.of(value);

export const RESOURCES = name('Resources');
/** 頁面用名稱取用的資源。很多軟體讓所有頁面共用同一份清單，沒用到的名稱就是別頁的圖片與字型。 */
export const NAMED_RESOURCES: ReadonlySet<PDFName> = new Set(['XObject', 'Font', 'ExtGState', 'Pattern', 'Shading', 'Properties'].map(name));

export function keepKeys(dict: PDFDict, allowed: ReadonlySet<PDFName>) {
  for (const key of dict.keys()) if (!allowed.has(key)) dict.delete(key);
}

/** 內容裡出現過的名稱，例如 `/Im1 Do` 的 Im1；內容讀不出來時是 null。 */
export function namesIn(holder: PDFObject, context: PDFContext): Set<PDFName> | null {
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
      return null;
    }
    for (const [, token] of new TextDecoder('latin1').decode(bytes).matchAll(/\/([^\s/<>[\](){}%]+)/g)) found.add(name(token));
  }
  return found;
}

/** 沒有自己的資源清單，用的是頁面的清單。 */
export function borrowsResources(target: PDFObject | undefined): target is PDFDict | PDFStream {
  const dict = target instanceof PDFStream ? target.dict : target;
  return dict instanceof PDFDict && !dict.has(RESOURCES)
    && (dict.lookup(name('Subtype')) === name('Form') || dict.has(name('CharProcs')) || (target instanceof PDFStream && dict.has(name('PatternType'))));
}

/** 讓頁面只帶自己用到的圖片與字型，取出這一頁時才不會連別頁的內容一起帶走。有內容讀不出來就不動。 */
export function trimResources(node: PDFPageLeaf): void {
  const { context } = node;
  const resources = node.Resources();
  const wanted = resources && namesIn(node, context);
  if (!wanted) return;
  const trimmed = resources.clone();
  const groups: PDFDict[] = [];
  for (const [category, value] of resources.entries()) {
    const group = NAMED_RESOURCES.has(category) && context.lookup(value);
    if (!(group instanceof PDFDict)) continue;
    const own = group.clone();
    trimmed.set(category, own);
    groups.push(own);
  }
  // 走訪途中加入的名稱，也會輪到。
  for (const key of wanted) {
    for (const group of groups) {
      const target = group.lookup(key);
      if (!borrowsResources(target)) continue;
      const more = namesIn(target, context);
      if (!more) return;
      for (const each of more) wanted.add(each);
    }
  }
  for (const group of groups) keepKeys(group, wanted);
  node.set(RESOURCES, trimmed);
}
