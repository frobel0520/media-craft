import { PDFDict, PDFDocument, PDFName, PDFRef, type PDFObject, type PDFPage } from 'pdf-lib';
import { goalFinder, keepBookmarks, readBookmarks, showsBookmarks, sortBookmarks, uriOf, viewOf, type Bookmark, type Goal } from './pdf-bookmarks';
import { fixField, formOf, type FieldPainter } from './pdf-field';
import { packLayers, unpackLayers } from './pdf-layers';
import { keepKeys, trimResources } from './pdf-resources';
import { isMarkup, isWidget, kindOf, listAnnotations } from './pdf-widgets';

const name = (value: string) => PDFName.of(value);

/** 打開來取頁面的 PDF。 */
export interface CopySource {
  document: PDFDocument;
  bookmarks: Bookmark[];
  /** 打開時顯示書籤欄。 */
  shown: boolean;
  goalOf: (dict: PDFDict) => Goal | null;
  form: PDFDict | undefined;
  /** 整理過的頁面上，每一個註解指向哪一頁；連到網站的連結和不是連結的是 null。 */
  links: Map<number, Array<Goal | null>>;
}

export async function openSource(file: File): Promise<CopySource> {
  const document = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
  const goalOf = goalFinder(document);
  return { document, bookmarks: readBookmarks(document, goalOf), shown: showsBookmarks(document), goalOf, form: formOf(document), links: new Map() };
}

const keySet = (list: string) => new Set(list.split(' ').map(name));
/** 連結的位置與樣子；其他的設定會連到別的頁面。 */
const LINK_KEYS = keySet('Type Subtype Rect QuadPoints Border BS C H F Contents');
/** 螢光筆、手寫、圖章等註解的內容與樣子。動作不留，會連到別的頁面。 */
const NOTE_KEYS = keySet('Type Subtype Rect Contents NM M F AP AS Border C CA ca BM BS BE T Subj RC CreationDate Popup Parent Open IRT RT State StateModel '
  + 'QuadPoints IC RD LE L LL LLE LLO Cap CP CO IT Measure Vertices InkList Name Sy DA DS Q CL OverlayText Repeat RO FS');
/** 註解之間的關係：便利貼的視窗、回覆的是哪一個。 */
const TIES = ['Popup', 'Parent', 'IRT'].map(name);
const [POPUP, ATTACHED] = [name('Popup'), name('FileAttachment')];

/** 填好的欄位畫成頁面的內容；連結與註解留著，但先不指向別的頁面，不然複製一頁就會整份一起帶走。 */
async function tidyPage({ document, goalOf, form, links }: CopySource, index: number, paint?: FieldPainter) {
  if (links.has(index)) return;
  const page = document.getPage(index);
  const { context } = document;
  const goals: Array<Goal | null> = [];
  const kept: PDFRef[] = [];
  const notes: PDFDict[] = [];
  for (const { entry, dict } of listAnnotations(page)) {
    if (isWidget(dict)) {
      await fixField(page, dict, form, paint);
      continue;
    }
    if (isMarkup(dict) || kindOf(dict) === POPUP || kindOf(dict) === ATTACHED) {
      keepKeys(dict, NOTE_KEYS);
      kept.push(entry instanceof PDFRef ? entry : context.register(dict));
      goals.push(null);
      notes.push(dict);
      continue;
    }
    const goal = kindOf(dict) === name('Link') ? goalOf(dict) : null;
    const uri = kindOf(dict) === name('Link') && !goal ? uriOf(dict) : undefined;
    if (!goal && !uri) continue;
    const link = dict.clone();
    keepKeys(link, LINK_KEYS);
    if (uri) {
      const action = context.obj({ S: 'URI' });
      action.set(name('URI'), uri);
      link.set(name('A'), action);
    }
    kept.push(context.register(link));
    goals.push(goal);
  }
  const here = new Set<PDFObject>(kept);
  for (const note of notes) for (const key of TIES) if (!here.has(note.get(key)!)) note.delete(key);
  for (const key of ['Annots', 'AA', 'B']) page.node.delete(name(key));
  if (kept.length) page.node.set(name('Annots'), context.obj(kept));
  links.set(index, goals);
}

/** 複製頁面。連結、註解與圖層的設定一起帶著，連結指向的頁面沒有帶到就拿掉。 */
export async function copyPages(output: PDFDocument, source: CopySource, indices: readonly number[], paint?: FieldPainter): Promise<PDFPage[]> {
  const { document, links } = source;
  const isPart = indices.length < document.getPageCount();
  for (const index of indices) {
    await tidyPage(source, index, paint);
    if (isPart) trimResources(document.getPage(index).node);
  }
  const putBack = packLayers(document, indices.map((index) => document.getPage(index).node));
  const pages = await output.copyPages(document, [...indices]);
  putBack();
  unpackLayers(output, pages.map((page) => page.node));
  const targets = new Map<number, PDFRef>();
  indices.forEach((index, at) => { if (!targets.has(index)) targets.set(index, pages[at]!.ref); });
  const used = new Set<PDFObject>();
  const dropped = new Set<PDFObject>();
  pages.forEach((page, at) => {
    const goals = links.get(indices[at]!)!;
    if (!goals.length) return;
    const copies: PDFDict[] = [];
    const moved = new Map<PDFObject, PDFRef>();
    const kept = listAnnotations(page).flatMap(({ entry, dict }, order) => {
      const goal = goals[order];
      const target = goal && targets.get(goal.index);
      if (goal && !target) {
        dropped.add(entry);
        return [];
      }
      // 同一頁複製兩次時，註解要各有一份。
      const isRepeat = used.has(entry);
      used.add(entry);
      const own = isRepeat ? dict.clone() : dict;
      if (goal) own.set(name('Dest'), viewOf(output.context, target!, goal.view));
      if (!isRepeat) return [entry];
      const ref = output.context.register(own);
      copies.push(own);
      moved.set(entry, ref);
      return [ref];
    });
    for (const copy of copies) for (const key of TIES) if (copy.has(key)) copy.set(key, moved.get(copy.get(key)!)!);
    if (kept.length) page.node.set(name('Annots'), output.context.obj(kept));
    else page.node.delete(name('Annots'));
  });
  // 同一頁可能複製兩次，全部看完才能刪。
  for (const entry of dropped) output.context.delete(entry as PDFRef);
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
