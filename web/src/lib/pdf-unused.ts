import { PDFArray, PDFDict, PDFName, PDFRef, PDFStream, type PDFContext, type PDFDocument, type PDFObject } from 'pdf-lib';
import { borrowsResources, keepKeys, NAMED_RESOURCES, namesIn, RESOURCES } from './pdf-resources';

const STRUCTURE = new Set(['StructElem', 'StructTreeRoot'].map((value) => PDFName.of(value)));

/** 有內容讀不出來時，當作每一個名稱都用到。 */
export class EveryName extends Set<PDFName> {
  override has() {
    return true;
  }
}

/** 從 `roots` 走一遍，找出真正用到的物件，並從資源清單拿掉沒有頁面用到的名稱。 */
function findUsed(context: PDFContext, roots: PDFObject[], unreadable: () => Set<PDFName>): Set<PDFRef> {
  const namesUsed = (holder: PDFObject) => namesIn(holder, context) ?? unreadable();
  const used = new Set<PDFRef>();
  const visited = new Set<PDFRef>();
  const pending = [...roots];
  /** 每份資源清單裡用到的名稱。 */
  const needed = new Map<PDFDict, Set<PDFName>>();
  /** 標記為要留下，但只看裡面用得到的部分。 */
  const open = (value: PDFObject | undefined) => {
    if (value instanceof PDFRef) used.add(value);
    return value && context.lookup(value);
  };
  const isStructure = (value: PDFObject | undefined) => (
    value instanceof PDFDict && STRUCTURE.has(value.lookup(PDFName.of('Type')) as PDFName)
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
        if (borrowsResources(target)) for (const each of namesUsed(target)) wanted.add(each);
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
    if (dict.has(RESOURCES)) visitResources(dict.get(RESOURCES), namesUsed(value!));
  }
  for (const [group, wanted] of needed) keepKeys(group, wanted);
  return used;
}

/**
 * 存檔時會寫出所有物件，包括已經沒有人用的，所以要自己刪掉。
 * `unreadable`：有內容讀不出來，不知道用了哪些名稱時要怎麼辦。
 */
export function dropUnused({ context }: PDFDocument, unreadable: () => Set<PDFName>) {
  const { Root, Info } = context.trailerInfo;
  const used = findUsed(context, [Root!, ...(Info ? [Info] : [])], unreadable);
  for (const [ref] of context.enumerateIndirectObjects()) if (!used.has(ref)) context.delete(ref);
}

/** 刪掉從文件走不到的物件，例如改版前的舊資料；用得到的一律不動。 */
export function dropUnreachable({ context }: PDFDocument) {
  const { Root, Info } = context.trailerInfo;
  const used = new Set<PDFObject>();
  const pending: PDFObject[] = [Root!, ...(Info ? [Info] : [])];
  while (pending.length) {
    let value: PDFObject | undefined = pending.pop();
    if (value instanceof PDFRef) {
      if (used.has(value)) continue;
      used.add(value);
      value = context.lookup(value);
    }
    if (value instanceof PDFArray) for (const item of value.asArray()) pending.push(item);
    const dict = value instanceof PDFStream ? value.dict : value;
    if (dict instanceof PDFDict) for (const item of dict.values()) pending.push(item);
  }
  for (const [ref] of context.enumerateIndirectObjects()) if (!used.has(ref)) context.delete(ref);
}
