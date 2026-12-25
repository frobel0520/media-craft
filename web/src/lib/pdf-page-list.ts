import type { PdfPageEdit, PdfTurn } from './pdf-limits';

/** 畫面上的一頁。 */
export interface PdfPageItem {
  id: number;
  file: File;
  /** 在原檔案裡的頁次，從 0 起算。 */
  page: number;
  turn: PdfTurn;
  /** 和這一頁一樣大的白紙。 */
  blank?: boolean;
}

const turnRight = (item: PdfPageItem): PdfPageItem => ({ ...item, turn: ((item.turn + 90) % 360) as PdfTurn });

export function turnPages(pages: PdfPageItem[], id?: number): PdfPageItem[] {
  return pages.map((item) => (id === undefined || item.id === id ? turnRight(item) : item));
}

/** 在這一頁後面加一張一樣大的白紙。 */
export function insertBlank(pages: PdfPageItem[], id: number): PdfPageItem[] {
  // 檔案的頁面從 1 往上編號，白紙往下編，不會重複。
  const blankId = Math.min(0, ...pages.map((item) => item.id)) - 1;
  return pages.flatMap((item) => (item.id === id ? [item, { ...item, id: blankId, blank: true }] : [item]));
}

/** 每份檔案只傳一次，頁面用檔案的順序來指。 */
export function toArrangement(pages: PdfPageItem[]): { files: File[]; pages: PdfPageEdit[] } {
  const files = [...new Set(pages.map(({ file }) => file))];
  return { files, pages: pages.map(({ file, page, turn, blank }) => ({ file: files.indexOf(file), page, turn, ...(blank && { blank }) })) };
}
