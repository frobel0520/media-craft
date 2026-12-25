import type { Box, Size } from './crop-box';
import { MIN_VIDEO_BPS } from './video-compress';
import { MERGE_QUALITIES, MERGE_SIZES, type MergeQuality } from './video-merge-plan';

export const LAYOUT_MAX_FILES = 4;

export const LAYOUTS = [
  { id: 'columns', title: '左右並排', desc: '比較前後差別' },
  { id: 'rows', title: '上下並排', desc: '適合直式短影片' },
  { id: 'grid', title: '排成格子', desc: '每列兩部，最多四部' },
  { id: 'inset', title: '子母畫面', desc: '小畫面放在角落' },
] as const;
export type LayoutId = (typeof LAYOUTS)[number]['id'];

/** `auto` 依影片的大小決定，不會有黑邊。 */
export const LAYOUT_SIZES = [{ id: 'auto', width: 0, height: 0, label: '依影片決定' }, ...MERGE_SIZES.filter(({ width }) => width > 0)] as const;
export type LayoutSize = (typeof LAYOUT_SIZES)[number]['id'];

export const CORNERS = [
  { id: 'bottom-right', label: '右下角' }, { id: 'bottom-left', label: '左下角' }, { id: 'top-right', label: '右上角' }, { id: 'top-left', label: '左上角' },
] as const;
export type Corner = (typeof CORNERS)[number]['id'];

export const INSET_SHAPES = [{ id: 'rounded', label: '圓角' }, { id: 'circle', label: '圓形' }, { id: 'square', label: '直角' }] as const;
export type InsetShape = (typeof INSET_SHAPES)[number]['id'];
export const [INSET_MIN, INSET_MAX] = [15, 50];
export const GAP_MAX = 60;

export interface LayoutOptions {
  layout: LayoutId;
  size: LayoutSize;
  /** 影片和格子的比例不同時：完整放入留邊，或填滿裁掉。 */
  fit: 'contain' | 'cover';
  /** 影片之間隔幾個像素，子母畫面不使用。 */
  gap: number;
  corner: Corner;
  shape: InsetShape;
  /** 小畫面占整個畫面的百分之幾。 */
  insetPercent: number;
}

export interface Cell extends Box {
  radius: number;
  fit: 'contain' | 'cover';
}

export interface LayoutPlan extends Size { cells: Cell[] }

/** 輸出的長邊最多這麼長，再大有些裝置播不動。 */
const MAX_SIDE = 1920;
const even = (length: number) => Math.max(2, Math.round(length / 2) * 2);

/** 把 `size` 放進 `box` 中間；`cover` 會超出，畫的時候要裁掉。 */
export function placeInside({ width, height }: Size, box: Box, fit: 'contain' | 'cover'): Box {
  const scale = (fit === 'cover' ? Math.max : Math.min)(box.width / width, box.height / height);
  const [w, h] = [width * scale, height * scale];
  return { x: box.x + (box.width - w) / 2, y: box.y + (box.height - h) / 2, width: w, height: h };
}

/** 排成一條，`lengths` 是各格在排列方向的長度。邊界取整數，格子之間才不會有縫。 */
function strip(lengths: readonly number[], across: number, gap: number, vertical: boolean): Box[] {
  let at = 0;
  return lengths.map((length) => {
    const [from, to] = [Math.round(at), Math.round(at + length)];
    at += length + gap;
    return vertical ? { x: 0, y: from, width: across, height: to - from } : { x: from, y: 0, width: to - from, height: across };
  });
}

/** 每部都一樣高（上下排時一樣寬），保持原本的比例，所以不必留黑邊。 */
function naturalStrip(sizes: readonly Size[], gap: number, vertical: boolean): LayoutPlan {
  const across = Math.min(...sizes.map(({ width, height }) => (vertical ? width : height)));
  const along = sizes.map(({ width, height }) => across * (vertical ? height / width : width / height));
  const gaps = gap * (sizes.length - 1);
  const scale = Math.min(1, (MAX_SIDE - gaps) / along.reduce((sum, length) => sum + length, 0), MAX_SIDE / across);
  const width = even(across * scale);
  const total = even(along.reduce((sum, length) => sum + length * scale, gaps));
  const stretch = (total - gaps) / along.reduce((sum, length) => sum + length, 0);
  const cells = strip(along.map((length) => length * stretch), width, gap, vertical).map((box) => ({ ...box, radius: 0, fit: 'cover' as const }));
  return vertical ? { width, height: total, cells } : { width: total, height: width, cells };
}

/** 每格一樣大，最後一列只有一部時放中間。 */
function evenCells({ width, height }: Size, count: number, columns: number, gap: number): Box[] {
  const rows = Math.ceil(count / columns);
  const [w, h] = [(width - gap * (columns - 1)) / columns, (height - gap * (rows - 1)) / rows];
  return Array.from({ length: count }, (_, index) => {
    const row = Math.floor(index / columns);
    const inRow = Math.min(columns, count - row * columns);
    const left = (index % columns) * (w + gap) + ((columns - inRow) * (w + gap)) / 2;
    const [x, y] = [Math.round(left), Math.round(row * (h + gap))];
    return { x, y, width: Math.round(left + w) - x, height: Math.round(row * (h + gap) + h) - y };
  });
}

/** 縮小到長邊不超過上限，寬高都是偶數。 */
function limited({ width, height }: Size): Size {
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  return { width: even(width * scale), height: even(height * scale) };
}

function insetCell(canvas: Size, video: Size, { insetPercent, shape, corner }: LayoutOptions): Cell {
  const room = { x: 0, y: 0, width: (canvas.width * insetPercent) / 100, height: (canvas.height * insetPercent) / 100 };
  const placed = placeInside(shape === 'circle' ? { width: 1, height: 1 } : video, room, 'contain');
  const [width, height] = [Math.round(placed.width), Math.round(placed.height)];
  const margin = Math.round(Math.min(canvas.width, canvas.height) * 0.03);
  const short = Math.min(width, height);
  return {
    width, height, fit: 'cover',
    x: corner.endsWith('left') ? margin : canvas.width - width - margin,
    y: corner.startsWith('top') ? margin : canvas.height - height - margin,
    radius: shape === 'circle' ? short / 2 : shape === 'rounded' ? Math.round(short * 0.08) : 0,
  };
}

/** 決定輸出的大小，以及每部影片放在哪裡。`videos` 是轉正後的大小。 */
export function planLayout(videos: readonly Size[], options: LayoutOptions): LayoutPlan {
  const { layout, size, fit, gap } = options;
  const chosen = LAYOUT_SIZES.find(({ id }) => id === size)!;
  const canvas = chosen.width ? { width: chosen.width, height: chosen.height } : null;
  const first = videos[0]!;
  if (layout === 'inset') {
    const { width, height } = canvas ?? limited(first);
    const main: Cell = { x: 0, y: 0, width, height, radius: 0, fit: canvas ? fit : 'cover' };
    return { width, height, cells: [main, ...videos.slice(1).map((video) => insetCell({ width, height }, video, options))] };
  }
  const columns = layout === 'rows' ? 1 : layout === 'columns' ? videos.length : Math.min(2, videos.length);
  if (!canvas && layout !== 'grid') return naturalStrip(videos, gap, layout === 'rows');
  const rows = Math.ceil(videos.length / columns);
  const { width, height } = canvas ?? limited({ width: first.width * columns + gap * (columns - 1), height: first.height * rows + gap * (rows - 1) });
  return { width, height, cells: evenCells({ width, height }, videos.length, columns, gap).map((box) => ({ ...box, radius: 0, fit })) };
}

/** 排在一起時最多用幾部，以及不能輸出的原因。 */
export function layoutProblem(layout: LayoutId, count: number): string {
  if (count < 2) return '請再加入至少一部影片';
  return layout === 'inset' && count > 2 ? `子母畫面只用兩部，請移除 ${count - 2} 部` : '';
}

/** 播到哪裡結束。 */
export const LAYOUT_ENDINGS = [
  { id: 'longest', label: '最長的播完' }, { id: 'shortest', label: '最短的播完' }, { id: 'first', label: '第 1 部播完' },
] as const;
export type LayoutEnding = (typeof LAYOUT_ENDINGS)[number]['id'];

export function layoutSeconds(lengths: readonly number[], ending: LayoutEnding): number {
  if (ending === 'first') return lengths[0]!;
  return ending === 'longest' ? Math.max(...lengths) : Math.min(...lengths);
}

/** 重新壓縮至少要這麼多，再低會看得出色塊。 */
const LEAST_BITS_PER_PIXEL = 0.03;

/** 依畫面大小與原檔的位元率決定位元率；原檔本來就低時，再加也不會變清楚。 */
export function layoutBitrates({ width, height }: Size, fps: number, sources: ReadonlyArray<{ bytes: number; durationSec: number }>, qualityId: MergeQuality) {
  const quality = MERGE_QUALITIES.find(({ id }) => id === qualityId)!;
  const pixels = width * height * Math.max(30, fps);
  const sourceBps = sources.reduce((sum, { bytes, durationSec }) => sum + (durationSec > 0 ? (bytes * 8) / durationSec : 0), 0);
  return {
    videoBitsPerSecond: Math.round(Math.max(MIN_VIDEO_BPS, Math.min(pixels * quality.bitsPerPixel, Math.max(sourceBps * 1.5, pixels * LEAST_BITS_PER_PIXEL)))),
    audioBitsPerSecond: quality.audioBps as number,
  };
}

/** 常見的每秒格數；量出來差一點點時用標準的數字，才不會慢慢錯開。 */
const COMMON_FPS = [24_000 / 1001, 24, 25, 30_000 / 1001, 30, 48, 50, 60_000 / 1001, 60];

/** 照最順的那部決定每秒幾格，最多 60。 */
export function layoutFps(rates: readonly number[]): number {
  const fps = Math.min(60, Math.max(1, ...rates));
  const near = COMMON_FPS.reduce((best, each) => (Math.abs(each - fps) < Math.abs(best - fps) ? each : best));
  return Math.abs(near - fps) / near < 0.005 ? near : Math.max(10, fps);
}
