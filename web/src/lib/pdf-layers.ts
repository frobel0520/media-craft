import { PDFArray, PDFDict, PDFHexString, PDFName, PDFRef, PDFStream, PDFString, type PDFContext, type PDFDocument, type PDFObject } from 'pdf-lib';

const name = (value: string) => PDFName.of(value);
/** 圖層的設定暫時放在這裡，跟著頁面一起複製。 */
const PACKED = name('CarriedLayers');
const [PROPERTIES, GROUPS, DEFAULT, OFF, ON, BASE] = ['OCProperties', 'OCGs', 'D', 'OFF', 'ON', 'BaseState'].map(name) as [PDFName, PDFName, PDFName, PDFName, PDFName, PDFName];
/** 清單裡只有圖層的編號，可以直接接在一起。 */
const LISTS = [OFF, ...['Order', 'AS', 'RBGroups', 'Locked'].map(name)];

const listOf = (dict: PDFDict, key: PDFName) => {
  const list = dict.lookup(key);
  return list instanceof PDFArray ? list.asArray() : [];
};

/** 預設隱藏的圖層。有的檔案寫「全部隱藏，只列出要顯示的」。 */
function hiddenOf(layers: PDFDict): PDFObject[] {
  const settings = layers.lookup(DEFAULT);
  if (!(settings instanceof PDFDict)) return [];
  const listed = listOf(settings, OFF);
  if (settings.lookup(BASE) !== OFF) return listed;
  const shown = new Set(listOf(settings, ON));
  return [...new Set([...listOf(layers, GROUPS).filter((group) => !shown.has(group)), ...listed])];
}

/** 從這些地方走得到的圖層。 */
function groupsIn(context: PDFContext, roots: readonly PDFObject[], all: ReadonlySet<PDFObject>): Set<PDFObject> {
  const found = new Set<PDFObject>();
  const visited = new Set<PDFObject>();
  const pending = [...roots];
  while (pending.length) {
    let value: PDFObject | undefined = pending.pop();
    if (value instanceof PDFRef) {
      if (visited.has(value)) continue;
      visited.add(value);
      if (all.has(value)) {
        found.add(value);
        continue;
      }
      value = context.lookup(value);
    }
    if (value instanceof PDFArray) for (const item of value.asArray()) pending.push(item);
    const dict = value instanceof PDFStream ? value.dict : value;
    if (dict instanceof PDFDict) for (const [key, item] of dict.entries()) if (key !== name('Parent')) pending.push(item);
  }
  return found;
}

/** 清單裡只留下用到的圖層；分組的名稱跟著留，整組都沒用到就拿掉。 */
function pick(context: PDFContext, value: PDFObject, wanted: ReadonlySet<PDFObject>): PDFObject | null {
  if (wanted.has(value)) return value;
  const target = context.lookup(value);
  if (target instanceof PDFString || target instanceof PDFHexString) return target;
  if (target instanceof PDFArray) {
    const kept = target.asArray().flatMap((item) => pick(context, item, wanted) ?? []);
    return kept.some((item) => !(item instanceof PDFString || item instanceof PDFHexString)) ? context.obj(kept) : null;
  }
  // 列印或輸出時自動切換的設定，裡面也有一份圖層清單。
  const inner = target instanceof PDFDict && target.has(GROUPS) ? pick(context, target.get(GROUPS)!, wanted) : null;
  if (!inner) return null;
  const copy = (target as PDFDict).clone();
  copy.set(GROUPS, inner);
  return copy;
}

/** 把這些頁面（或頁面的資源清單）用到的圖層設定放在上面，複製時就會一起帶到另一份文件。回傳的函式把它拿掉。 */
export function packLayers({ catalog, context }: PDFDocument, holders: readonly PDFDict[]): () => void {
  const layers = catalog.lookup(PROPERTIES);
  const wanted = layers instanceof PDFDict ? groupsIn(context, holders, new Set(listOf(layers, GROUPS))) : new Set<PDFObject>();
  if (!(layers instanceof PDFDict) || !wanted.size) return () => undefined;
  const settings = layers.lookup(DEFAULT);
  const packed = context.obj({});
  packed.set(GROUPS, context.obj([...wanted]));
  for (const key of LISTS) {
    const source = key === OFF ? hiddenOf(layers) : settings instanceof PDFDict ? listOf(settings, key) : [];
    packed.set(key, context.obj(source.flatMap((item) => pick(context, item, wanted) ?? [])));
  }
  for (const holder of holders) holder.set(PACKED, packed);
  return () => {
    for (const holder of holders) holder.delete(PACKED);
  };
}

/** 複製完之後，把帶過來的圖層設定加進這份文件，原本隱藏的才會維持隱藏。 */
export function unpackLayers({ catalog, context }: PDFDocument, holders: readonly PDFDict[]) {
  const packed = holders.find((holder) => holder.has(PACKED))?.lookup(PACKED);
  for (const holder of holders) holder.delete(PACKED);
  if (!(packed instanceof PDFDict)) return;
  const found = catalog.lookup(PROPERTIES);
  const layers = found instanceof PDFDict ? found : context.obj({});
  const existing = layers.lookup(DEFAULT);
  const settings = existing instanceof PDFDict ? existing : context.obj({});
  const hidden = hiddenOf(layers);
  for (const key of LISTS) {
    const list = [...(key === OFF ? hidden : listOf(settings, key)), ...listOf(packed, key)];
    if (list.length) settings.set(key, context.obj(list));
  }
  for (const key of [ON, BASE]) settings.delete(key);
  layers.set(GROUPS, context.obj([...listOf(layers, GROUPS), ...listOf(packed, GROUPS)]));
  layers.set(DEFAULT, settings);
  if (layers !== found) catalog.set(PROPERTIES, layers);
}
