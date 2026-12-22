export type CollageLayout = 'column' | 'row' | 'grid';

export interface CollageOptions {
  layout: CollageLayout;
  /** 直向與格子是整張的寬度，橫向是高度；null 代表依圖片決定，不放大。 */
  size: number | null;
  /** 圖片之間的距離，單位是輸出像素。 */
  gap: number;
  /** 四周也留一樣寬的邊。 */
  border: boolean;
  background: string;
  columns: number;
  /** 每一格的寬高比，例如 4 / 3。 */
  cellRatio: number;
  /** 格子裡的圖片：填滿並裁掉超出的部分，或完整放入並留邊。 */
  fit: 'cover' | 'contain';
}

export interface Size {
  width: number;
  height: number;
}

export interface Rect extends Size {
  x: number;
  y: number;
}

/** 上下各要略過多少像素，用來接合重複的截圖。 */
export interface Trim {
  top: number;
  bottom: number;
}

export interface Placement {
  source: Rect;
  target: Rect;
}

export interface Collage extends Size {
  placements: Placement[];
  /** 超過上限而縮小。 */
  reduced: boolean;
}

export interface CollageLimits {
  side: number;
  pixels: number;
}

export const COLLAGE_MAX_FILES = 30;
export const COLLAGE_MAX_BYTES = 200 * 1024 * 1024;
export const COLLAGE_MAX_COLUMNS = 6;
/** 沒有指定尺寸時的上限，避免幾張大照片就排出過大的圖。 */
const AUTO_SIZE = 4096;
/** Firefox 的畫布單邊最多 32,767 px；總像素再多，一般裝置的記憶體會不夠。 */
export const COLLAGE_LIMITS: CollageLimits = { side: 32_000, pixels: 64_000_000 };
/** 手機的畫布上限常常比較小，畫不出來時改用這組再試一次。 */
export const COLLAGE_SMALL_LIMITS: CollageLimits = { side: 16_000, pixels: 16_000_000 };
const NO_TRIM: Trim = { top: 0, bottom: 0 };

/** 算出每張圖片要取哪一塊、畫在哪裡。`trims` 只用於直向，有接合的地方不留間距。 */
export function layoutCollage(
  images: readonly Size[], options: CollageOptions, limits: CollageLimits = COLLAGE_LIMITS, trims: readonly Trim[] = [],
): Collage {
  const sources = images.map(({ width, height }, index): Rect => {
    const { top, bottom } = options.layout === 'column' ? trims[index] ?? NO_TRIM : NO_TRIM;
    return { x: 0, y: top, width, height: height - top - bottom };
  });
  const size = options.size ?? Math.min(AUTO_SIZE, naturalSize(sources, options));
  const joined = (index: number) => options.layout === 'column' && (trims[index]?.top ?? 0) > 0;
  const plan = arrange(sources, options, size, options.gap, joined);
  const ratio = Math.min(1, limits.side / Math.max(plan.width, plan.height), Math.sqrt(limits.pixels / (plan.width * plan.height)));
  if (ratio === 1) return round(plan, false);
  // 留一點餘裕，四捨五入後才不會又超過。
  const smaller = ratio * 0.999;
  return round(arrange(sources, options, size * smaller, options.gap * smaller, joined), true);
}

/** 讓最大的那張維持原尺寸所需的寬度（橫向時是高度）。 */
function naturalSize(sources: Rect[], { layout, columns, cellRatio, fit, gap, border }: CollageOptions): number {
  const edge = border ? gap * 2 : 0;
  if (layout === 'column') return Math.max(...sources.map(({ width }) => width)) + edge;
  if (layout === 'row') return Math.max(...sources.map(({ height }) => height)) + edge;
  const used = Math.min(columns, sources.length);
  const cells = sources.map(({ width, height }) => (
    fit === 'cover' ? Math.min(width, height * cellRatio) : Math.max(width, height * cellRatio)
  ));
  return Math.max(...cells) * used + gap * (used - 1) + edge;
}

type Plan = Omit<Collage, 'reduced'>;

function arrange(sources: Rect[], options: CollageOptions, size: number, gap: number, joined: (index: number) => boolean): Plan {
  const edge = options.border ? gap : 0;
  const inner = Math.max(1, size - edge * 2);
  if (options.layout === 'grid') return arrangeGrid(sources, options, inner, gap, edge);
  const vertical = options.layout === 'column';
  let at = edge;
  const placements = sources.map((source, index): Placement => {
    if (index > 0 && !joined(index)) at += gap;
    const length = vertical ? source.height * inner / source.width : source.width * inner / source.height;
    const target = vertical
      ? { x: edge, y: at, width: inner, height: length }
      : { x: at, y: edge, width: length, height: inner };
    at += length;
    return { source, target };
  });
  const total = at + edge;
  const across = inner + edge * 2;
  return vertical ? { width: across, height: total, placements } : { width: total, height: across, placements };
}

/** 最後一列不滿時，把那一列的格子加寬補滿，才不會留下空洞。 */
function arrangeGrid(sources: Rect[], { columns, cellRatio, fit }: CollageOptions, inner: number, gap: number, edge: number): Plan {
  const perRow = Math.min(columns, sources.length);
  const rows = Math.ceil(sources.length / perRow);
  const cellHeight = Math.max(1, (inner - gap * (perRow - 1)) / perRow) / cellRatio;
  const placements = sources.map((source, index): Placement => {
    const row = Math.floor(index / perRow);
    const inRow = row === rows - 1 ? sources.length - row * perRow : perRow;
    const width = Math.max(1, (inner - gap * (inRow - 1)) / inRow);
    const cell = {
      x: edge + (index % perRow) * (width + gap), y: edge + row * (cellHeight + gap), width, height: cellHeight,
    };
    return fit === 'cover' ? { source: cropTo(source, cell), target: cell } : { source, target: fitInto(source, cell) };
  });
  return { width: inner + edge * 2, height: rows * cellHeight + (rows - 1) * gap + edge * 2, placements };
}

/** 從圖片中央取出和格子一樣比例的一塊。 */
function cropTo(source: Rect, cell: Size): Rect {
  const scale = Math.min(source.width / cell.width, source.height / cell.height);
  const [width, height] = [cell.width * scale, cell.height * scale];
  return { x: source.x + (source.width - width) / 2, y: source.y + (source.height - height) / 2, width, height };
}

function fitInto(source: Size, cell: Rect): Rect {
  const scale = Math.min(cell.width / source.width, cell.height / source.height);
  const [width, height] = [source.width * scale, source.height * scale];
  return { x: cell.x + (cell.width - width) / 2, y: cell.y + (cell.height - height) / 2, width, height };
}

/** 對齊整數像素。以邊界取整，相鄰的圖片之間才不會出現細縫。 */
function round(plan: Plan, reduced: boolean): Collage {
  const placements = plan.placements.map(({ source, target }) => {
    const [x, y] = [Math.round(target.x), Math.round(target.y)];
    return {
      source,
      target: {
        x, y,
        width: Math.max(1, Math.round(target.x + target.width) - x),
        height: Math.max(1, Math.round(target.y + target.height) - y),
      },
    };
  });
  return { width: Math.max(1, Math.round(plan.width)), height: Math.max(1, Math.round(plan.height)), placements, reduced };
}
