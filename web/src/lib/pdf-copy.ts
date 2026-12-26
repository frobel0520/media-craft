import { PDFDict, PDFDocument, PDFName, type PDFObject, type PDFPage, type PDFRef } from 'pdf-lib';
import { goalFinder, keepBookmarks, readBookmarks, showsBookmarks, sortBookmarks, uriOf, viewOf, type Bookmark, type Goal } from './pdf-bookmarks';
import { trimResources } from './pdf-resources';
import { listAnnotations } from './pdf-widgets';

const name = (value: string) => PDFName.of(value);

/** 打開來取頁面的 PDF。 */
export interface CopySource {
  document: PDFDocument;
  bookmarks: Bookmark[];
  /** 打開時顯示書籤欄。 */
  shown: boolean;
  goalOf: (dict: PDFDict) => Goal | null;
  /** 整理過的頁面上，每一個連結指向哪裡；連到網站的是 null。 */
  links: Map<number, Array<Goal | null>>;
}

export async function openSource(file: File): Promise<CopySource> {
  const document = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
  const goalOf = goalFinder(document);
  return { document, bookmarks: readBookmarks(document, goalOf), shown: showsBookmarks(document), goalOf, links: new Map() };
}

/** 連結的位置與樣子；其他的設定會連到別的頁面。 */
const LINK_KEYS = new Set(['Type', 'Subtype', 'Rect', 'QuadPoints', 'Border', 'BS', 'C', 'H', 'F', 'Contents'].map(name));

/** 頁面上只留下連結，並且先不指向別的頁面，不然複製一頁就會整份一起帶走。 */
function tidyPage({ document, goalOf, links }: CopySource, index: number) {
  if (links.has(index)) return;
  const page = document.getPage(index);
  const goals: Array<Goal | null> = [];
  const kept: PDFRef[] = [];
  for (const { dict } of listAnnotations(page)) {
    if (dict.lookup(name('Subtype')) !== name('Link')) continue;
    const goal = goalOf(dict);
    const uri = goal ? undefined : uriOf(dict);
    if (!goal && !uri) continue;
    const link = dict.clone();
    for (const key of link.keys()) if (!LINK_KEYS.has(key)) link.delete(key);
    if (uri) {
      const action = document.context.obj({ S: 'URI' });
      action.set(name('URI'), uri);
      link.set(name('A'), action);
    }
    kept.push(document.context.register(link));
    goals.push(goal);
  }
  for (const key of ['Annots', 'AA', 'B']) page.node.delete(name(key));
  if (kept.length) page.node.set(name('Annots'), document.context.obj(kept));
  links.set(index, goals);
}

/** 複製頁面。連結一起帶著，指向的頁面沒有帶到就拿掉。 */
export async function copyPages(output: PDFDocument, source: CopySource, indices: readonly number[]): Promise<PDFPage[]> {
  const { document, links } = source;
  const isPart = indices.length < document.getPageCount();
  for (const index of indices) {
    tidyPage(source, index);
    if (isPart) trimResources(document.getPage(index).node);
  }
  const pages = await output.copyPages(document, [...indices]);
  const targets = new Map<number, PDFRef>();
  indices.forEach((index, at) => { if (!targets.has(index)) targets.set(index, pages[at]!.ref); });
  const used = new Set<PDFObject>();
  pages.forEach((page, at) => {
    const goals = links.get(indices[at]!)!;
    if (!goals.length) return;
    const kept = listAnnotations(page).flatMap(({ entry, dict }, order) => {
      const goal = goals[order];
      const target = goal && targets.get(goal.index);
      if (goal && !target) {
        output.context.delete(entry as PDFRef);
        return [];
      }
      // 同一頁複製兩次時，連結要各有一份。
      const isRepeat = used.has(entry);
      used.add(entry);
      const link = isRepeat ? dict.clone() : dict;
      if (goal) link.set(name('Dest'), viewOf(output.context, target!, goal.view));
      return [isRepeat ? output.context.register(link) : entry];
    });
    if (kept.length) page.node.set(name('Annots'), output.context.obj(kept));
    else page.node.delete(name('Annots'));
  });
  return pages;
}

/** 這份檔案的書籤換成輸出的頁次；`places` 是原本的頁次與新的頁次。 */
export function carryBookmarks({ document, bookmarks }: CopySource, places: ReadonlyArray<readonly [number, number]>): Bookmark[] {
  const found = new Map<number, number>();
  for (const [from, to] of places) if (!found.has(from)) found.set(from, to);
  const kept = keepBookmarks(bookmarks, (page) => found.get(page), found.size === document.getPageCount());
  const inOrder = places.every(([from], index) => !index || from >= places[index - 1]![0]);
  return inOrder ? kept : sortBookmarks(kept);
}
