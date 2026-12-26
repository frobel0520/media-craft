import {
  PDFArray, PDFDict, PDFHexString, PDFName, PDFNull, PDFNumber, PDFRef, PDFString,
  type PDFContext, type PDFDocument, type PDFObject, type PDFPage,
} from 'pdf-lib';
import { areaOf } from './pdf-page-box';
import { textOf } from './pdf-strings';

const name = (value: string) => PDFName.of(value);

/** 跳到頁面上的哪裡，照 PDF 的寫法，例如 `['XYZ', 72, 700, null]`。 */
export type PageView = ReadonlyArray<string | number | null>;
export interface Bookmark {
  title: string;
  /** 第幾層，從 0 起算；最多比前一個深一層。 */
  level: number;
  /** 下一層要不要先展開。 */
  open: boolean;
  /** 跳到第幾頁，從 0 起算；不是跳到這份檔案的頁面時是 null。 */
  page: number | null;
  view: PageView;
  /** 打開網站的書籤。 */
  uri?: string;
  /** 紅、綠、藍，0 到 1。 */
  color?: number[];
  /** 1 是斜體，2 是粗體，可以相加。 */
  style?: number;
}

/** 避免壞掉的檔案讓清單沒完沒了。 */
export const BOOKMARKS_MAX = 20_000;
const DEEPEST = 60;
const UNKNOWN: PageView = ['XYZ', null, null, null];

const itemsOf = (value: PDFObject | undefined): Array<PDFObject | undefined> => (value instanceof PDFArray ? value.asArray().map((_, at) => value.lookup(at)) : []);
const numbersOf = (value: PDFObject | undefined) => itemsOf(value).flatMap((item) => (item instanceof PDFNumber ? [item.asNumber()] : []));

/** 文件裡取了名字的位置，書籤與連結用名字來指。 */
function readNames({ catalog }: PDFDocument): Map<string, PDFObject> {
  const found = new Map<string, PDFObject>();
  const seen = new Set<PDFDict>();
  const add = (key: string, value: PDFObject | undefined) => { if (value && !found.has(key)) found.set(key, value); };
  const visit = (node: PDFObject | undefined) => {
    if (!(node instanceof PDFDict) || seen.has(node)) return;
    seen.add(node);
    const names = itemsOf(node.lookup(name('Names')));
    for (let at = 1; at < names.length; at += 2) add(textOf(names[at - 1]), names[at]);
    itemsOf(node.lookup(name('Kids'))).forEach(visit);
  };
  const names = catalog.lookup(name('Names'));
  if (names instanceof PDFDict) visit(names.lookup(name('Dests')));
  // PDF 1.1 的寫法。
  const old = catalog.lookup(name('Dests'));
  if (old instanceof PDFDict) for (const [key] of old.entries()) add(key.decodeText(), old.lookup(key));
  return found;
}

/** 書籤或連結指向這份文件的哪裡；`Goal.page` 是頁面的編號。 */
export interface Goal { page: PDFRef; index: number; view: PageView }

export function goalFinder(document: PDFDocument): (dict: PDFDict) => Goal | null {
  const pages = document.getPages();
  const numbers = new Map<PDFObject, number>(pages.map(({ ref }, index) => [ref, index]));
  let named: Map<string, PDFObject> | null = null;
  const find = (value: PDFObject | undefined, depth = 0): Goal | null => {
    if (value instanceof PDFArray) {
      const [target, ...view] = value.asArray();
      // 照規定要指向頁面，有的軟體直接寫第幾頁。
      const index = numbers.get(target!) ?? (target instanceof PDFNumber ? target.asNumber() : -1);
      const page = pages[index];
      return page ? { page: page.ref, index, view: view.length ? view.map((_, at) => {
        const item = value.lookup(at + 1);
        return item instanceof PDFName ? item.decodeText() : item instanceof PDFNumber ? item.asNumber() : null;
      }) : UNKNOWN } : null;
    }
    if (depth > 3) return null;
    if (value instanceof PDFDict) return find(value.lookup(name('D')), depth + 1);
    const key = textOf(value);
    return key ? find((named ??= readNames(document)).get(key), depth + 1) : null;
  };
  return (dict) => {
    const action = dict.lookup(name('A'));
    return find(dict.lookup(name('Dest')) ?? (action instanceof PDFDict && action.lookup(name('S')) === name('GoTo') ? action.lookup(name('D')) : undefined));
  };
}

/** 打開網站的動作，網址照原本的寫法；不是的話是 undefined。 */
export function uriOf(dict: PDFDict): PDFObject | undefined {
  const action = dict.lookup(name('A'));
  return action instanceof PDFDict && action.lookup(name('S')) === name('URI') ? action.lookup(name('URI')) : undefined;
}

/** 書籤原本的資料，順序和 `readBookmarks` 相同。 */
export function listOutline({ catalog }: PDFDocument): Array<{ dict: PDFDict; level: number }> {
  const found: Array<{ dict: PDFDict; level: number }> = [];
  const seen = new Set<PDFDict>();
  const walk = (parent: PDFDict, level: number) => {
    for (let at = parent.lookup(name('First')); at instanceof PDFDict && !seen.has(at) && found.length < BOOKMARKS_MAX; at = at.lookup(name('Next'))) {
      seen.add(at);
      found.push({ dict: at, level });
      if (level < DEEPEST) walk(at, level + 1);
    }
  };
  const root = catalog.lookup(name('Outlines'));
  if (root instanceof PDFDict) walk(root, 0);
  return found;
}

export function readBookmarks(document: PDFDocument, goalOf = goalFinder(document)): Bookmark[] {
  return listOutline(document).map(({ dict, level }): Bookmark => {
    const goal = goalOf(dict);
    const uri = textOf(uriOf(dict));
    const count = dict.lookup(name('Count'));
    const color = numbersOf(dict.lookup(name('C')));
    const style = dict.lookup(name('F'));
    return {
      title: textOf(dict.lookup(name('Title'))).replace(/\s+/g, ' '), level, open: !(count instanceof PDFNumber && count.asNumber() < 0),
      page: goal?.index ?? null, view: goal?.view ?? UNKNOWN,
      ...(uri && { uri }), ...(color.length === 3 && color.some(Boolean) && { color }), ...(style instanceof PDFNumber && style.asNumber() && { style: style.asNumber() }),
    };
  });
}

/**
 * 只留下跳得到的書籤，頁次換成新的；`place` 回傳新的頁次，沒有留下的頁面是 undefined。
 * 章的那一頁沒有留下、底下的節還在時，章也留著，改成跳到第一個留下的節。
 */
export function keepBookmarks(list: readonly Bookmark[], place: (page: number) => number | undefined, whole: boolean): Bookmark[] {
  const kept: Bookmark[] = [];
  for (let at = list.length - 1; at >= 0; at--) {
    const mark = list[at]!;
    const page = mark.page === null ? undefined : place(mark.page);
    const next = kept.at(-1);
    const child = next && next.level > mark.level ? next : null;
    if (page !== undefined) kept.push({ ...mark, page });
    else if (mark.page === null && (whole || child)) kept.push(mark);
    else if (child) kept.push({ ...mark, page: child.page, view: child.view });
  }
  return kept.reverse();
}

/** 頁面換過順序時，書籤也照新的頁次排；底下的節跟著章走。 */
export function sortBookmarks(list: readonly Bookmark[]): Bookmark[] {
  const groups: Array<{ page: number; marks: Bookmark[] }> = [];
  const top = Math.min(...list.map(({ level }) => level));
  for (const mark of list) {
    if (mark.level === top || !groups.length) groups.push({ page: -1, marks: [mark] });
    else groups.at(-1)!.marks.push(mark);
  }
  let last = -1;
  for (const group of groups) last = group.page = group.marks.find(({ page }) => page !== null)?.page ?? last;
  return groups.sort((a, b) => a.page - b.page).flatMap(({ marks: [first, ...rest] }) => [first!, ...(rest.length ? sortBookmarks(rest) : [])]);
}

/** 頁面看起來的左上角，往下 `down` 點的位置；用還沒旋轉的 PDF 座標。 */
export function topOf(page: PDFPage, down = 0): PageView {
  const { x, y, width, height } = areaOf(page);
  const turn = ((page.getRotation().angle % 360) + 360) % 360;
  if (turn === 90) return ['XYZ', x + down, y, null];
  if (turn === 180) return ['XYZ', x + width, y + down, null];
  return turn === 270 ? ['XYZ', x + width - down, y + height, null] : ['XYZ', x, y + height - down, null];
}

/** 位置寫成 PDF 的格式。 */
export function viewOf(context: PDFContext, page: PDFRef, view: PageView): PDFArray {
  const target = context.obj([page]);
  for (const part of view) target.push(typeof part === 'string' ? name(part) : part === null ? PDFNull : PDFNumber.of(part));
  return target;
}

/**
 * 寫進書籤，換掉原本的。`draft` 可以交出原本的書籤，保留這裡沒有處理的設定；
 * 裡面已經有要跳去哪裡時就不改。
 */
export function writeBookmarks(document: PDFDocument, list: readonly Bookmark[], draft?: (index: number) => PDFDict | null) {
  const { context, catalog } = document;
  catalog.delete(name('Outlines'));
  if (!list.length) return;
  const pages = document.getPages();
  const root = context.nextRef();
  const refs = list.map(() => context.nextRef());
  /** 每一個的上一層；-1 是最上層。 */
  const parents: number[] = [];
  const children = new Map<number, number[]>();
  const above: number[] = [];
  list.forEach(({ level }, index) => {
    above.length = Math.min(level, above.length);
    const parent = above.at(-1) ?? -1;
    above.push(index);
    parents.push(parent);
    children.set(parent, [...(children.get(parent) ?? []), index]);
  });
  /** 展開時底下看得到幾個。 */
  const visible = list.map(() => 0);
  let shown = 0;
  for (let index = list.length - 1; index >= 0; index--) {
    const own = 1 + (list[index]!.open ? visible[index]! : 0);
    if (parents[index]! < 0) shown += own;
    else visible[parents[index]!]! += own;
  }
  const link = (dict: PDFDict, parent: number) => {
    const kids = children.get(parent);
    if (!kids) return;
    dict.set(name('First'), refs[kids[0]!]!);
    dict.set(name('Last'), refs[kids.at(-1)!]!);
  };
  list.forEach((mark, index) => {
    const own = draft?.(index) ?? null;
    const dict = own ?? context.obj({});
    for (const key of ['Parent', 'Prev', 'Next', 'First', 'Last', 'Count']) dict.delete(name(key));
    dict.set(name('Title'), PDFHexString.fromText(mark.title));
    dict.set(name('Parent'), parents[index]! < 0 ? root : refs[parents[index]!]!);
    if (!dict.has(name('Dest')) && !dict.has(name('A'))) {
      const page = mark.page === null ? undefined : pages[mark.page];
      if (page) dict.set(name('Dest'), viewOf(context, page.ref, mark.view));
      else if (mark.uri) dict.set(name('A'), context.obj({ S: 'URI', URI: PDFString.of(mark.uri.replace(/[^\x20-\x7e]/gu, encodeURIComponent).replace(/[\\()]/g, '\\$&')) }));
    }
    if (mark.color) dict.set(name('C'), context.obj(mark.color));
    if (mark.style) dict.set(name('F'), context.obj(mark.style));
    link(dict, index);
    if (visible[index]) dict.set(name('Count'), PDFNumber.of(mark.open ? visible[index]! : -visible[index]!));
    context.assign(refs[index]!, dict);
  });
  for (const kids of children.values()) {
    kids.forEach((kid, at) => {
      const dict = context.lookup(refs[kid]!, PDFDict);
      if (at) dict.set(name('Prev'), refs[kids[at - 1]!]!);
      if (at < kids.length - 1) dict.set(name('Next'), refs[kids[at + 1]!]!);
    });
  }
  const outline = context.obj({ Type: 'Outlines', Count: shown });
  link(outline, -1);
  context.assign(root, outline);
  catalog.set(name('Outlines'), root);
}

/** 打開檔案時一起顯示書籤欄。 */
export const showBookmarks = ({ catalog }: PDFDocument) => catalog.set(name('PageMode'), name('UseOutlines'));
export const showsBookmarks = ({ catalog }: PDFDocument) => catalog.lookup(name('PageMode')) === name('UseOutlines');
