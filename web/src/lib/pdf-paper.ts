import type { Box, Size } from './crop-box';
import { fitInside, PAPERS } from './pdf-sheets';

export interface PaperOptions {
  /** `first`：和第一頁一樣大。 */
  paper: keyof typeof PAPERS | 'first';
  /** `each`：直的頁用直的紙，橫的頁用橫的紙。 */
  turn: 'each' | 'portrait' | 'landscape';
  /** 比紙小的頁面放大；關掉時維持原本的大小，放在中間。 */
  enlarge: boolean;
  /** 四周至少留多少，單位是點。 */
  margin: number;
}

/** 頁面放到紙上的樣子，照畫面上看到的方向，左上角為原點。 */
export interface PaperPlan {
  sheet: Size;
  box: Box;
}

/** 差不到這麼多點就當作一樣大；不同軟體寫的 A4 會差一點點。 */
const SAME = 1;

/** `page` 與 `first` 是頁面顯示的大小，單位是點。已經是這種紙、也不用留邊時回傳 null。 */
export function planPaper(page: Size, first: Size, { paper, turn, enlarge, margin }: PaperOptions): PaperPlan | null {
  const [short, long] = paper === 'first' ? [Math.min(first.width, first.height), Math.max(first.width, first.height)] : PAPERS[paper];
  const wide = turn === 'each' ? page.width > page.height : turn === 'landscape';
  const sheet = wide ? { width: long, height: short } : { width: short, height: long };
  if (!margin && Math.abs(sheet.width - page.width) < SAME && Math.abs(sheet.height - page.height) < SAME) return null;
  const edge = Math.min(margin, short / 4);
  const inner = { x: edge, y: edge, width: sheet.width - edge * 2, height: sheet.height - edge * 2 };
  if (enlarge || page.width > inner.width || page.height > inner.height) return { sheet, box: fitInside(inner, page) };
  return { sheet, box: { x: (sheet.width - page.width) / 2, y: (sheet.height - page.height) / 2, width: page.width, height: page.height } };
}
