import type { Size } from './crop-box';
import type { ClipTrim } from './video-merge-plan';

export const SHOTS_MAX = 300;
export const PACES = [
  { id: 'every', title: '每隔幾秒', desc: '從頭開始，固定間隔' },
  { id: 'count', title: '總共幾張', desc: '平均分布在整段影片' },
] as const;
export type Pace = (typeof PACES)[number]['id'];

export type ShotType = 'image/jpeg' | 'image/png';

/** 剛開啟影片時的間隔：整數好記，張數不會太多。 */
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
export const defaultStep = (seconds: number): number => STEPS.find((step) => seconds / step <= 24) ?? STEPS.at(-1)!;

/** 會截幾張；不先列出每一張，間隔很短的長影片也不會卡住。 */
export const shotCount = ({ startSec, endSec }: ClipTrim, pace: Pace, amount: number): number =>
  pace === 'count' ? amount : Math.max(1, Math.ceil((endSec - startSec) / amount - 1e-6));

/** 每一張在影片的第幾秒。 */
export function shotTimes(range: ClipTrim, pace: Pace, amount: number): number[] {
  const count = shotCount(range, pace, amount);
  // 平均分布時取每一段的中間，開頭與結尾常常是黑的。
  const at = (index: number) => (pace === 'count' ? ((index + 0.5) * (range.endSec - range.startSec)) / count : index * amount);
  return Array.from({ length: count }, (_, index) => Math.round((range.startSec + at(index)) * 1000) / 1000);
}

/** 1:05 或 1:02:05，用在畫面上。 */
export function clock(sec: number): string {
  const whole = Math.floor(sec + 1e-6);
  const [hours, minutes, seconds] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, String(whole % 60).padStart(2, '0')];
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`;
}

/** 編號與時間都放進檔名，照名稱排列就是影片的順序。檔名不能有冒號。 */
export function shotName(baseName: string, index: number, count: number, sec: number, type: ShotType): string {
  const [seconds, minutes, hours] = clock(sec).split(':').reverse();
  const time = `${hours ? `${hours}h` : ''}${minutes!.padStart(2, '0')}m${seconds}s`;
  return `${baseName}-${String(index + 1).padStart(String(count).length, '0')}-${time}.${type === 'image/png' ? 'png' : 'jpg'}`;
}

/** 比較畫面用的小圖。 */
export const LOOK: Size = { width: 64, height: 36 };
/** 差這麼多才算不同，壓縮造成的誤差不算。 */
const DIFFERENT = 12;
/** 多一行字就看得出來；只有滑鼠游標移動不算。 */
const ENOUGH = 6;

/** 兩張小圖（RGBA）幾乎一樣，例如簡報停在同一頁。 */
export function looksSame(before: Uint8ClampedArray, after: Uint8ClampedArray): boolean {
  let changed = 0;
  for (let at = 0; at < before.length; at += 4) {
    const most = Math.max(Math.abs(before[at]! - after[at]!), Math.abs(before[at + 1]! - after[at + 1]!), Math.abs(before[at + 2]! - after[at + 2]!));
    if (most > DIFFERENT && ++changed >= ENOUGH) return false;
  }
  return true;
}

export const SHEET_COLUMNS = [2, 3, 4, 5, 6, 8, 10];
/** 有些瀏覽器的畫布不能更大。 */
const SHEET_MAX_PIXELS = 16_000_000;
const SHEET_MAX_SIDE = 8000;
const SHEET_WIDTH = 2400;

export interface SheetPlan extends Size {
  columns: number;
  gap: number;
  cell: Size;
}

/** 沒有指定時，讓總覽接近方形、略寬一點。 */
export const autoColumns = (count: number, shot: Size): number => Math.min(count, Math.max(1, Math.ceil(Math.sqrt((count * 1.2 * shot.height) / shot.width))));

/** 總覽圖的大小與每一格的大小；縮圖不會比截圖大。 */
export function planSheet(count: number, shot: Size, chosen: number | null): SheetPlan {
  const columns = Math.min(count, chosen ?? autoColumns(count, shot));
  const rows = Math.ceil(count / columns);
  const fit = (cellWidth: number): SheetPlan => {
    const gap = Math.max(4, Math.round(cellWidth * 0.03));
    const cell = { width: Math.round(cellWidth), height: Math.round((cellWidth * shot.height) / shot.width) };
    return { columns, gap, cell, width: columns * (cell.width + gap) + gap, height: rows * (cell.height + gap) + gap };
  };
  let plan = fit(Math.min(shot.width, SHEET_WIDTH / columns));
  // 間距縮到最小後就不再等比例，所以要重算幾次才會剛好放得下。
  while (plan.cell.width > 16 && (plan.width * plan.height > SHEET_MAX_PIXELS || Math.max(plan.width, plan.height) > SHEET_MAX_SIDE)) {
    const shrink = Math.min(0.99, Math.sqrt(SHEET_MAX_PIXELS / (plan.width * plan.height)), SHEET_MAX_SIDE / plan.height, SHEET_MAX_SIDE / plan.width);
    plan = fit(Math.floor(plan.cell.width * shrink));
  }
  return plan;
}

/** 第幾張放在哪裡。 */
export const cellAt = ({ columns, gap, cell }: SheetPlan, index: number) => ({
  x: gap + (index % columns) * (cell.width + gap),
  y: gap + Math.floor(index / columns) * (cell.height + gap),
});
