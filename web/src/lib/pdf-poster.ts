import type { Box, Size } from './crop-box';
import { PAPERS } from './pdf-sheets';

/** 把一頁放大，分到好幾張紙上印，再拼成海報。 */
export interface PosterOptions {
  paper: keyof typeof PAPERS;
  /** `auto`：跟著海報的方向，另一種明顯省紙時才換。 */
  turn: 'auto' | 'portrait' | 'landscape';
  /** 海報多大：橫排幾張紙、成品多寬，或維持原本的大小。 */
  by: 'sheets' | 'width' | 'actual';
  across: number;
  /** 公分。 */
  width: number;
  /** 紙邊留白，單位是公釐；多數印表機印不到紙的邊緣。 */
  margin: number;
  /** 相鄰兩張重複印的部分，單位是公釐；用來塗膠水與對齊。 */
  overlap: number;
  /** 在留白的地方印裁切線與編號。 */
  guides: boolean;
}

export const POSTER_ACROSS = { min: 1, max: 12 };
export const POSTER_WIDTH = { min: 5, max: 500 };
/** 一次最多用幾張紙。 */
export const POSTER_MAX_SHEETS = 400;

/** 一張紙印海報的哪一塊；`part` 是在成品上的位置，左上角為原點。 */
export interface PosterTile { row: number; column: number; part: Box }
/** 長度單位都是點。 */
export interface PosterPlan {
  sheet: Size;
  /** 成品的大小。 */
  size: Size;
  margin: number;
  overlap: number;
  columns: number;
  rows: number;
  tiles: PosterTile[];
}

const MM = 72 / 25.4;
/** 最後一排只多出這麼一點時，寧可整張縮小一些，少印一排。 */
const SLIVER = 0.12;
const LEAST = 1e-6;
/** 照張數排時，紙換方向海報也會變大，要省這麼多才值得換。 */
const WORTH_TURNING = 1.2;

interface Grid { sheet: Size; /** 一張紙印得到的範圍。 */ cell: Size; /** 下一張往後移多少。 */ step: Size }
type Side = 'width' | 'height';

const countFor = ({ cell, step }: Grid, side: Side, length: number) => 1 + Math.max(0, Math.ceil((length - cell[side]) / step[side] - LEAST));
const reach = ({ cell, step }: Grid, side: Side, count: number) => cell[side] + (count - 1) * step[side];

function sizeOn(grid: Grid, page: Size, { by, across, width }: PosterOptions): Size {
  if (by === 'actual') return page;
  const ratio = page.height / page.width;
  if (by === 'width') return { width: width * 10 * MM, height: width * 10 * MM * ratio };
  const full = reach(grid, 'width', across);
  const rows = countFor(grid, 'height', full * ratio);
  const fewer = reach(grid, 'height', rows - 1);
  if (rows > 1 && full * ratio - fewer < grid.step.height * SLIVER) return { width: fewer / ratio, height: fewer };
  return { width: full, height: full * ratio };
}

/** `page` 是頁面顯示的大小，單位是點。紙張太多時會說明原因。 */
export function planPoster(page: Size, options: PosterOptions): PosterPlan {
  const [short, long] = PAPERS[options.paper];
  const margin = options.margin * MM;
  const overlap = options.overlap * MM;
  let best: { grid: Grid; size: Size; columns: number; rows: number; used: number } | null = null;
  for (const wide of options.turn === 'auto' ? [page.width > page.height, page.width <= page.height] : [options.turn === 'landscape']) {
    const sheet = wide ? { width: long, height: short } : { width: short, height: long };
    const cell = { width: sheet.width - margin * 2, height: sheet.height - margin * 2 };
    const grid = { sheet, cell, step: { width: cell.width - overlap, height: cell.height - overlap } };
    const size = sizeOn(grid, page, options);
    const [columns, rows] = [countFor(grid, 'width', size.width), countFor(grid, 'height', size.height)];
    // 印出來的面積占了用掉的紙多少。
    const used = (size.width * size.height) / (columns * rows * cell.width * cell.height);
    if (!best || used > best.used * (options.by === 'sheets' ? WORTH_TURNING : 1) + LEAST) best = { grid, size, columns, rows, used };
  }
  const { grid: { sheet, cell, step }, size, columns, rows } = best!;
  if (columns * rows > POSTER_MAX_SHEETS) throw new Error(`會用到 ${columns * rows} 張紙，最多 ${POSTER_MAX_SHEETS} 張；請把海報改小`);
  const tiles = Array.from({ length: columns * rows }, (_, index) => {
    const [row, column] = [Math.floor(index / columns), index % columns];
    const [x, y] = [column * step.width, row * step.height];
    return { row, column, part: { x, y, width: Math.min(cell.width, size.width - x), height: Math.min(cell.height, size.height - y) } };
  });
  return { sheet, size, margin, overlap, columns, rows, tiles };
}

/** 印在紙邊的編號：第幾排的第幾張。 */
export const tileName = ({ row, column }: Pick<PosterTile, 'row' | 'column'>) => `${row + 1}-${column + 1}`;

/** 圖片放大以後，每英寸剩下幾點。圖片自己一頁時，一英寸是 96 點。 */
export const posterDpi = (page: Size, { size }: Pick<PosterPlan, 'size'>) => Math.round((96 * page.width) / size.width);
