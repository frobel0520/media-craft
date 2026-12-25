import type { Box, Size } from './crop-box';

/** 依序往下排；每一頁各自重複放滿一張；對折後裝訂成小冊子。 */
export type SheetWay = 'flow' | 'repeat' | 'booklet';
export const PER_SHEET = [2, 4, 6, 8, 9, 16] as const;

/** 紙張的短邊與長邊，單位是點（1/72 吋）。B4、B5 是台灣與日本用的尺寸，和 ISO 的不同。 */
export const PAPERS = {
  a4: [595.28, 841.89], a3: [841.89, 1190.55], a5: [419.53, 595.28], b4: [728.5, 1031.81], b5: [515.91, 728.5], letter: [612, 792],
} as const;
/** 頁面之間與紙邊的距離，單位是點；分別約 0、4、8 公釐。 */
const GAPS = { none: 0, small: 11, large: 23 } as const;

export interface SheetOptions {
  way: SheetWay;
  /** 小冊子固定是 2 頁。 */
  perSheet: (typeof PER_SHEET)[number];
  /** `same`：和第一頁一樣大。 */
  paper: keyof typeof PAPERS | 'same';
  turn: 'auto' | 'portrait' | 'landscape';
  /** 先由左到右、先由上到下，或由右到左（直書）。小冊子只分裝訂在左邊或右邊。 */
  order: 'across' | 'down' | 'right';
  gap: keyof typeof GAPS;
  /** 每一頁外面畫一圈細線。 */
  border: boolean;
}

export interface SheetPlan {
  sheet: Size;
  /** 每一格的位置，左上角為原點。 */
  cells: Box[];
  /** 每一張的每一格放哪一頁（從 0 起算）；空白是 null。 */
  sheets: Array<Array<number | null>>;
  border: boolean;
}

/** 等比例放到最大，置中。 */
export function fitInside({ x, y, width, height }: Box, page: Size): Box {
  const scale = Math.min(width / page.width, height / page.height);
  const [across, down] = [page.width * scale, page.height * scale];
  return { x: x + (width - across) / 2, y: y + (height - down) / 2, width: across, height: down };
}

function layCells(sheet: Size, columns: number, rows: number, edge: number, between: number, order: SheetOptions['order']): Box[] {
  const width = (sheet.width - edge * 2 - between * (columns - 1)) / columns;
  const height = (sheet.height - edge * 2 - between * (rows - 1)) / rows;
  return Array.from({ length: columns * rows }, (_, index) => {
    const [row, column] = order === 'down' ? [index % rows, Math.floor(index / rows)] : [Math.floor(index / columns), index % columns];
    const left = order === 'right' ? columns - 1 - column : column;
    return { x: edge + left * (width + between), y: edge + row * (height + between), width, height };
  });
}

/**
 * 小冊子每一面放哪兩頁：第一面是封底與封面，對折疊起來後頁次才會連續。
 * 頁數補到 4 的倍數，空白頁在最後。
 */
export function bookletSides(pages: readonly number[]): Array<Array<number | null>> {
  const total = Math.ceil(pages.length / 4) * 4;
  const at = (index: number) => pages[index] ?? null;
  return Array.from({ length: total / 2 }, (_, side) => (
    side % 2 ? [at(side), at(total - 1 - side)] : [at(total - 1 - side), at(side)]
  ));
}

/** `first` 是第一頁顯示的大小；直橫與排法照它挑，讓每一頁放到最大。 */
export function planSheets(pages: readonly number[], first: Size, { way, perSheet, paper, turn, order, gap, border }: SheetOptions): SheetPlan {
  const booklet = way === 'booklet';
  const count = booklet ? 2 : perSheet;
  const [short, long] = paper === 'same' ? [Math.min(first.width, first.height), Math.max(first.width, first.height)] : PAPERS[paper];
  const edge = GAPS[gap];
  // 小冊子對折後，兩半的邊界要一樣寬。
  const between = booklet ? edge * 2 : edge;
  let best: { sheet: Size; cells: Box[]; area: number } | null = null;
  for (const landscape of booklet ? [true] : turn === 'auto' ? [false, true] : [turn === 'landscape']) {
    const sheet = landscape ? { width: long, height: short } : { width: short, height: long };
    for (let columns = 1; columns <= count; columns++) {
      if (count % columns || (booklet && columns !== 2)) continue;
      const cells = layCells(sheet, columns, count / columns, edge, between, order);
      if (cells[0].width <= 0 || cells[0].height <= 0) continue;
      const { width, height } = fitInside(cells[0], first);
      if (!best || width * height > best.area * 1.001) best = { sheet, cells, area: width * height };
    }
  }
  if (!best) throw new Error('頁面太小，請減少每張的頁數或把間距改小');
  const sheets = booklet ? bookletSides(pages)
    : way === 'repeat' ? pages.map((page) => Array<number>(count).fill(page))
      : Array.from({ length: Math.ceil(pages.length / count) }, (_, index) => (
        Array.from({ length: count }, (_, at) => pages[index * count + at] ?? null)
      ));
  return { sheet: best.sheet, cells: best.cells, sheets, border };
}
