import { largestBox, moveBox, type Box, type Size } from './crop-box';
import { editedName } from './edited-name';

export const SPLIT_MAX_BYTES = 50 * 1024 * 1024;
export const SPLIT_MAX_PIXELS = 64_000_000;
/** 每排與每列最多幾張。 */
export const SPLIT_MAX_SIDE = 10;
export const SPLIT_MAX_PARTS = 50;

export interface SplitGrid {
  columns: number;
  rows: number;
  /** 每一張的寬高比；null 是把整張圖片平均分。 */
  ratio: number | null;
}

/** 每張都符合比例的最大範圍；`near` 是先前的範圍，換格數時維持同一個中心。 */
export function gridArea({ columns, rows, ratio }: SplitGrid, image: Size, near?: Box): Box {
  if (!ratio) return { x: 0, y: 0, width: image.width, height: image.height };
  const box = largestBox((columns * ratio) / rows, image);
  return near ? moveBox(box, near.x + (near.width - box.width) / 2, near.y + (near.height - box.height) / 2, image) : box;
}

/** 由左到右、由上到下。平均分時每個像素剛好屬於其中一張；指定比例時每張一樣大。 */
export function gridParts({ columns, rows, ratio }: SplitGrid, area: Box): Box[] {
  const width = Math.floor(area.width / columns + 1e-6);
  const height = ratio ? Math.floor(width / ratio + 1e-6) : 0;
  return Array.from({ length: columns * rows }, (_, index) => {
    const [column, row] = [index % columns, Math.floor(index / columns)];
    if (ratio) return { x: Math.floor(area.x + 1e-6) + column * width, y: Math.floor(area.y + 1e-6) + row * height, width, height };
    const [left, top] = [Math.round((area.width * column) / columns), Math.round((area.height * row) / rows)];
    return {
      x: left, y: top,
      width: Math.round((area.width * (column + 1)) / columns) - left, height: Math.round((area.height * (row + 1)) / rows) - top,
    };
  });
}

/** 相鄰像素的亮度差超過這個值才算邊緣；JPEG 的雜訊比較小。 */
const EDGE = 24;

/** 每一列有幾處左右相鄰的顏色明顯不同。文字很多，空白處是 0。 */
export function countEdges(rgba: Uint8ClampedArray, width: number): number[] {
  const rows: number[] = [];
  for (let at = 0; at < rgba.length;) {
    let [edges, before] = [0, -1];
    for (const end = at + width * 4; at < end; at += 4) {
      const light = (rgba[at]! * 77 + rgba[at + 1]! * 150 + rgba[at + 2]! * 29) >> 8;
      if (before >= 0 && Math.abs(light - before) > EDGE) edges++;
      before = light;
    }
    rows.push(edges);
  }
  return rows;
}

export type SplitLength = { by: 'count'; count: number } | { by: 'height'; height: number };

/** 為了避開文字，切的位置最多移動每張高度的這個比例。 */
const REACH = 0.2;

/**
 * 長圖要在哪幾列切開。指定張數時前後都能移動；指定高度時只往上移，每張都不會超過。
 * 不給 `edges` 就照長度切。
 */
export function cutRows(height: number, length: SplitLength, edges?: readonly number[]): number[] {
  const sums = [0];
  for (const count of edges ?? []) sums.push(sums.at(-1)! + count);
  /** 選切開的地方：最怕切到文字，其次要離文字遠，最後才是離原本的位置近。 */
  const settle = (target: number, from: number, to: number, reach: number) => {
    if (!edges) return target;
    const near = Math.max(4, Math.round(reach / 10));
    let [best, lowest] = [target, Infinity];
    for (let y = Math.max(1, Math.ceil(from)); y <= Math.min(height - 1, Math.floor(to)); y++) {
      const [top, bottom] = [Math.max(0, y - near), Math.min(height, y + near)];
      const cost = 4 * (edges[y - 1]! + edges[y]!) + (sums[bottom]! - sums[top]!) / (bottom - top) + Math.abs(y - target) / reach;
      if (cost < lowest) [best, lowest] = [y, cost];
    }
    return best;
  };
  const cuts: number[] = [];
  if (length.by === 'count') {
    const part = height / length.count;
    for (let index = 1; index < length.count; index++) {
      const target = Math.round(part * index);
      cuts.push(settle(target, target - part * REACH, target + part * REACH, part * REACH));
    }
  } else {
    for (let start = 0; height - start > length.height; start = cuts.at(-1)!) {
      const target = start + length.height;
      cuts.push(settle(target, target - length.height * REACH, target, length.height * REACH));
    }
  }
  return cuts;
}

export const rowParts = (cuts: readonly number[], { width, height }: Size): Box[] =>
  [0, ...cuts].map((y, index) => ({ x: 0, y, width, height: (cuts[index] ?? height) - y }));

/** 檔名加上編號；位數補齊，排序才會正確。 */
export const partName = (name: string, type: string, index: number, count: number) =>
  editedName(name, type, String(index + 1).padStart(String(count).length, '0'));
