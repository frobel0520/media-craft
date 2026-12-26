/** 貼紙怎麼排在紙上。單位都是公釐，左上角為原點。 */

export interface Sheet {
  paper: { width: number; height: number };
  columns: number;
  rows: number;
  /** 一張貼紙的大小。 */
  width: number;
  height: number;
  /** 貼紙之間的距離。 */
  gapX: number;
  gapY: number;
  /** 第一張離紙邊多遠。 */
  left: number;
  top: number;
}

export const A4 = { width: 210, height: 297 };

/** 排在正中間。 */
const centred = (sheet: Omit<Sheet, 'left' | 'top'>): Sheet => ({
  ...sheet,
  left: (sheet.paper.width - sheet.columns * sheet.width - (sheet.columns - 1) * sheet.gapX) / 2,
  top: (sheet.paper.height - sheet.rows * sheet.height - (sheet.rows - 1) * sheet.gapY) / 2,
});
const a4 = (columns: number, rows: number, width: number, height: number, gapX = 0) => centred({ paper: A4, columns, rows, width, height, gapX, gapY: 0 });
const roll = (width: number, height: number) => centred({ paper: { width, height }, columns: 1, rows: 1, width, height, gapX: 0, gapY: 0 });

/** 市面上常見的規格。 */
export const A4_SHEETS: readonly Sheet[] = [
  a4(2, 4, 99.1, 67.7, 2.5), a4(2, 5, 99.1, 57, 2.5), a4(3, 4, 63.5, 72, 2.5), a4(2, 7, 99.1, 38.1, 2.5), a4(2, 8, 99.1, 33.9, 2.5), a4(3, 6, 63.5, 46.6, 2.5),
  a4(3, 7, 63.5, 38.1, 2.5), a4(3, 8, 63.5, 33.9, 2.5), a4(3, 8, 70, 37), a4(3, 10, 70, 29.7), a4(4, 10, 52.5, 29.7), a4(4, 11, 48.5, 25.4), a4(5, 13, 38.1, 21.2, 2.5),
];
/** 標籤機一次印一張，紙就是貼紙的大小。 */
export const ROLL_SHEETS: readonly Sheet[] = [roll(40, 30), roll(50, 30), roll(60, 40), roll(70, 50), roll(100, 100)];

export const isRoll = ({ columns, rows, paper, width, height }: Sheet) => columns * rows === 1 && paper.width === width && paper.height === height;
export const cellsOn = ({ columns, rows }: Sheet) => columns * rows;

/** 例如「24 格，每格 70 × 37 公釐」。 */
export const describeSheet = (sheet: Sheet) => (
  isRoll(sheet) ? `${sheet.width} × ${sheet.height} 公釐` : `${cellsOn(sheet)} 格，每格 ${sheet.width} × ${sheet.height} 公釐`);

/** 一般印表機印不到紙的邊緣，大約是這麼寬。 */
const UNPRINTABLE = 4.5;

/** 內容離貼紙的邊至少多遠。貼紙排到紙邊時，最外圈的要多留一點；每一張都一樣，看起來才整齊。 */
export function edgesOf(sheet: Sheet): { x: number; y: number } {
  const { paper, columns, rows, width, height, gapX, gapY, left, top } = sheet;
  const usual = Math.min(3, Math.max(1, Math.min(width, height) * 0.06));
  if (isRoll(sheet)) return { x: usual, y: usual };
  const outer = (before: number, after: number) => Math.max(usual, UNPRINTABLE - Math.max(0, Math.min(before, after)));
  return {
    x: Math.min(width * 0.2, outer(left, paper.width - left - columns * width - (columns - 1) * gapX)),
    y: Math.min(height * 0.2, outer(top, paper.height - top - rows * height - (rows - 1) * gapY)),
  };
}

/** 排不下時的說明；沒問題時是空字串。印表機本來就印不到邊緣，差一點點沒關係。 */
export function sheetProblem({ paper, columns, rows, width, height, gapX, gapY, left, top }: Sheet): string {
  const over = [
    left + columns * width + (columns - 1) * gapX - paper.width > 0.5 && '寬', top + rows * height + (rows - 1) * gapY - paper.height > 0.5 && '高',
  ].filter(Boolean);
  return over.length ? `貼紙加起來比紙還${over.join('也比較')}，請改少一點或小一點` : '';
}

export interface Place { page: number; x: number; y: number }

/** 第 `index` 張貼在哪裡，由左到右、由上到下；第一頁從第 `start` 格開始（從 0 起算）。 */
export function placeOf(sheet: Sheet, index: number, start: number): Place {
  const at = index + start;
  const cell = at % cellsOn(sheet);
  return {
    page: Math.floor(at / cellsOn(sheet)),
    x: sheet.left + (cell % sheet.columns) * (sheet.width + sheet.gapX), y: sheet.top + Math.floor(cell / sheet.columns) * (sheet.height + sheet.gapY),
  };
}

/** 要印哪些，依序是第幾種。`fill`：重複到把最後一頁印滿。 */
export function orderLabels(kinds: number, { copies, fill, start }: { copies: number; fill: boolean; start: number }, cells: number): number[] {
  if (!kinds) return [];
  if (!fill) return Array.from({ length: kinds * copies }, (_, index) => Math.floor(index / copies));
  const total = Math.ceil((kinds + start) / cells) * cells - start;
  // 同一種的排在一起，比較好撕；除不盡時前面的多一張。
  return Array.from({ length: total }, (_, index) => Math.floor((index * kinds) / total));
}
