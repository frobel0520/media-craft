import type { PdfPageEdit, PdfTurn } from './pdf-limits';

/** 畫面上的一頁。 */
export interface PdfPageItem {
  id: number;
  file: File;
  /** 在原檔案裡的頁次，從 0 起算。 */
  page: number;
  turn: PdfTurn;
}

const turnRight = (item: PdfPageItem): PdfPageItem => ({ ...item, turn: ((item.turn + 90) % 360) as PdfTurn });

export function turnPages(pages: PdfPageItem[], id?: number): PdfPageItem[] {
  return pages.map((item) => (id === undefined || item.id === id ? turnRight(item) : item));
}

/** 把一頁移到指定的位置（從 0 起算），超出範圍時移到最前或最後。 */
export function movePage(pages: PdfPageItem[], id: number, to: number): PdfPageItem[] {
  const from = pages.findIndex((item) => item.id === id);
  const target = Math.min(pages.length - 1, Math.max(0, to));
  if (from < 0 || from === target) return pages;
  const next = pages.filter((item) => item.id !== id);
  next.splice(target, 0, pages[from]);
  return next;
}

/** 每份檔案只傳一次，頁面用檔案的順序來指。 */
export function toArrangement(pages: PdfPageItem[]): { files: File[]; pages: PdfPageEdit[] } {
  const files = [...new Set(pages.map(({ file }) => file))];
  return { files, pages: pages.map(({ file, page, turn }) => ({ file: files.indexOf(file), page, turn })) };
}
