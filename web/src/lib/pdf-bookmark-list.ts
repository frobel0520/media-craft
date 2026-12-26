import type { Bookmark } from './pdf-bookmarks';
import { depthOf, type Heading } from './pdf-headings';
import type { PdfPart } from './pdf-range';

/** 畫面清單上的一個書籤。 */
export interface BookmarkRow {
  id: number;
  title: string;
  /** 第幾層，從 0 起算。 */
  level: number;
  open: boolean;
  /** 跳到第幾頁，從 0 起算；網站或沒有設定時是 null。 */
  page: number | null;
  /** 離頁面上緣多遠，單位是點；沒有就是頁面最上面。 */
  top?: number;
  /** 檔案裡原本第幾個；沒有改頁次時，跳到的位置和樣子照原本的。 */
  origin?: number;
  uri?: string;
}

export const toRows = (bookmarks: readonly Bookmark[], newId: () => number): BookmarkRow[] => bookmarks.map(({ title, level, open, page, uri }, origin) => (
  { id: newId(), title, level, open, page, origin, ...(uri && { uri }) }
));
/** 找到的標題比書籤多一點上緣，跳過去時字才不會貼著邊。 */
const ABOVE = 8;
export const fromHeadings = (headings: readonly Heading[], newId: () => number): BookmarkRow[] => headings.map(({ title, level, page, top }) => (
  { id: newId(), title, level, open: true, page, top: Math.max(0, top - ABOVE) }
));

/** 每一個最多比前一個深一層。 */
export function tidyLevels(rows: readonly BookmarkRow[]): BookmarkRow[] {
  let last = -1;
  return rows.map((row) => {
    last = Math.min(row.level, last + 1);
    return row.level === last ? row : { ...row, level: last };
  });
}

/** 這一個和它底下的全部，到第幾個為止（不含）。 */
export function endOf(rows: readonly BookmarkRow[], index: number): number {
  let end = index + 1;
  while (end < rows.length && rows[end]!.level > rows[index]!.level) end++;
  return end;
}

/** 往裡或往外一層，底下的一起動；不能動時回傳 null。 */
export function shiftRow(rows: readonly BookmarkRow[], index: number, by: 1 | -1): BookmarkRow[] | null {
  const { level } = rows[index]!;
  if (by < 0 ? level === 0 : index === 0 || rows[index - 1]!.level < level) return null;
  const end = endOf(rows, index);
  return tidyLevels(rows.map((row, at) => (at >= index && at < end ? { ...row, level: row.level + by } : row)));
}

/** 和同一層的前一個或後一個交換，底下的一起動；不能動時回傳 null。 */
export function moveRow(rows: readonly BookmarkRow[], index: number, by: 1 | -1): BookmarkRow[] | null {
  const { level } = rows[index]!;
  const end = endOf(rows, index);
  if (by > 0) return end < rows.length && rows[end]!.level === level ? moveRow(rows, end, -1) : null;
  let before = index - 1;
  while (before >= 0 && rows[before]!.level > level) before--;
  if (before < 0 || rows[before]!.level < level) return null;
  return [...rows.slice(0, before), ...rows.slice(index, end), ...rows.slice(before, index), ...rows.slice(end)];
}

/** 拿掉一個，底下的往外一層。 */
export function removeRow(rows: readonly BookmarkRow[], index: number): BookmarkRow[] {
  const end = endOf(rows, index);
  return tidyLevels(rows.flatMap((row, at) => (at === index ? [] : [at > index && at < end ? { ...row, level: row.level - 1 } : row])));
}

/** 依頁次放進清單，層級和旁邊的一樣。 */
export function insertRow(rows: readonly BookmarkRow[], row: Omit<BookmarkRow, 'level'> & { page: number }): BookmarkRow[] {
  const placeOf = ({ page, top = 0 }: { page: number | null; top?: number }) => (page ?? -1) * 1e6 + top;
  let at = rows.length;
  while (at > 0 && (rows[at - 1]!.page === null || placeOf(rows[at - 1]!) > placeOf(row))) at--;
  // 前面都是沒有頁次的項目時，放在它們後面。
  if (at === 0) while (at < rows.length && rows[at]!.page === null) at++;
  const level = Math.max(rows[at - 1]?.level ?? 0, rows[at]?.level ?? 0);
  return tidyLevels([...rows.slice(0, at), { ...row, level }, ...rows.slice(at)]);
}

/** 目錄裡的一行；`page` 是印在上面的頁碼。 */
export interface TocLine { title: string; page: number | null; level: number }
/** 標題、點點點或空白、頁碼。 */
const ENTRY = /^(.*?\S)(?:\s*[.·…‧﹒．。_\-–—]{2,}\s*|\s+[.·…‧﹒]?\s*|[.·…‧﹒．]\s+)(?:第\s*|p\.?\s*)?([0-9０-９]{1,5})(?:\s*頁)?$/i;
/** 前言常用羅馬數字當頁碼，沒辦法換成第幾頁。 */
const ROMAN = /(?:[.·…‧﹒_]{2,}|\t|\s{2,})\s*[ivxl]{1,6}$/;

/** 讀出貼上的目錄。層級看縮排，沒有縮排時看編號。 */
export function parseToc(text: string): TocLine[] {
  const lines = text.split(/\r?\n/).map((line) => line.replace(/\u3000/g, '  ').replace(/\s+$/, '')).filter((line) => /\S/.test(line));
  const read = lines.map((line) => {
    const indent = /^\s*/.exec(line.replace(/\t/g, '    '))![0].length;
    const entry = ENTRY.exec(line.trim());
    const title = (entry ? entry[1]! : line.trim().replace(ROMAN, '')).replace(/[\s.·…‧﹒_]+$/, '').replace(/\s+/g, ' ');
    return { title, indent, page: entry ? Number(entry[2]!.normalize('NFKC')) : null, depth: depthOf(title).depth };
  }).filter(({ title }) => title);
  const key = new Set(read.map(({ indent }) => indent)).size > 1 ? 'indent' : 'depth';
  const steps = [...new Set(read.map((line) => line[key]))].sort((a, b) => a - b);
  let last = -1;
  return read.map((line) => {
    last = Math.min(steps.indexOf(line[key]), last + 1);
    return { title: line.title, page: line.page, level: last };
  });
}

/** 目錄換成書籤；`first` 是目錄的第 1 頁在 PDF 的第幾頁（從 1 起算）。沒有頁碼的跟著下一個。`outside` 是超出這份 PDF 的行數。 */
export function fromToc(lines: readonly TocLine[], first: number, pageCount: number, newId: () => number): { rows: BookmarkRow[]; outside: number } {
  let outside = 0;
  let next: number | null = null;
  const rows: BookmarkRow[] = [];
  for (const { title, page, level } of [...lines].reverse()) {
    if (page !== null) {
      next = page + first - 2;
      if (next < 0 || next >= pageCount) outside++;
    }
    rows.push({ id: 0, title, level, open: true, page: next });
  }
  rows.reverse();
  // 最後幾行沒有頁碼時，跟著前一個。
  rows.forEach((row, index) => { row.page ??= rows[index - 1]?.page ?? 0; });
  return { rows: rows.map((row) => ({ ...row, id: newId() })), outside };
}

/** 依書籤分開：每個書籤到下一個之前是一份；`depth` 是看到第幾層（從 0 起算）。 */
export function splitByBookmarks(bookmarks: readonly Bookmark[], depth: number, pageCount: number): Array<PdfPart & { title: string }> {
  const starts = new Map<number, string>();
  for (const { page, level, title } of bookmarks) if (page !== null && level <= depth && !starts.has(page)) starts.set(page, title);
  if (starts.size && !starts.has(0)) starts.set(0, '');
  const pages = [...starts.keys()].sort((a, b) => a - b);
  return pages.map((first, index) => ({ first, last: (pages[index + 1] ?? pageCount) - 1, title: starts.get(first)! }));
}
