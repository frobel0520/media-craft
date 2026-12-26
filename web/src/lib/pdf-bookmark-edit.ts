import { PDFName } from 'pdf-lib';
import type { BookmarkRow } from './pdf-bookmark-list';
import { listOutline, readBookmarks, showBookmarks, showsBookmarks, topOf, writeBookmarks, type Bookmark } from './pdf-bookmarks';
import { describePdfFailure } from './pdf-files';
import { editPdf, loadPdf } from './pdf-stamp';
import { dropUnreachable } from './pdf-unused';

export async function readOutline(file: File): Promise<{ bookmarks: Bookmark[]; shown: boolean }> {
  try {
    const document = await loadPdf(file);
    return { bookmarks: readBookmarks(document), shown: showsBookmarks(document) };
  } catch (error) {
    throw describePdfFailure(file, error);
  }
}

/** 換成清單上的書籤。沒有改過頁次的，跳到的位置、顏色與其他設定都照原本的。 */
export function setBookmarks(file: File, rows: readonly BookmarkRow[], show: boolean) {
  return editPdf(file, async (document, pages) => {
    const originals = listOutline(document).map(({ dict }) => dict);
    const before = readBookmarks(document);
    const isSame = ({ origin, page }: BookmarkRow) => origin !== undefined && before[origin]?.page === page;
    const list = rows.map((row): Bookmark => {
      const { title, level, open, top = 0 } = row;
      const old = row.origin === undefined ? undefined : before[row.origin];
      if (old && isSame(row)) return { ...old, title, level, open };
      const page = Math.min(pages.length - 1, Math.max(0, row.page ?? 0));
      return { ...(old?.color && { color: old.color }), ...(old?.style && { style: old.style }), title, level, open, page, view: topOf(pages[page]!, top) };
    });
    writeBookmarks(document, list, (index) => (isSame(rows[index]!) ? originals[rows[index]!.origin!]!.clone() : null));
    if (show && rows.length) showBookmarks(document);
    else if (showsBookmarks(document)) document.catalog.delete(PDFName.of('PageMode'));
    dropUnreachable(document);
  });
}
