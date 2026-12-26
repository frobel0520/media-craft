import type { Rgb } from './chroma-key';
import type { Box, Size } from './crop-box';
import { MERGE_SIZES } from './video-merge-plan';

export const KEY_SIZES = [{ id: 'auto', width: 0, height: 0, label: '跟綠幕影片一樣' }, ...MERGE_SIZES.filter(({ width }) => width > 0)] as const;
export type KeySize = (typeof KEY_SIZES)[number]['id'];
export const [SCALE_MIN, SCALE_MAX] = [20, 250];
/** 每一邊最多裁掉百分之幾。 */
export const EDGE_MAX = 45;

export interface KeyLook {
  color: Rgb;
  strength: number;
  softness: number;
  spill: number;
  /** 布幕沒有拍滿時，四邊各裁掉百分之幾。 */
  edges: { left: number; right: number; top: number; bottom: number };
  /** 100 是和輸出的畫面一樣高。 */
  scale: number;
  /** 離原本的位置多遠，以輸出的寬與高為 1。原本是靠下置中，被畫面切掉的身體才不會浮在半空中。 */
  x: number;
  y: number;
}

const MAX_SIDE = 1920;
const even = (length: number) => Math.max(2, Math.round(length / 2) * 2);

/** 輸出的大小；跟影片一樣時，太大的縮小到裝置播得動。 */
export function keySize({ width, height }: Size, sizeId: KeySize): Size {
  const chosen = KEY_SIZES.find(({ id }) => id === sizeId)!;
  if (chosen.width) return { width: chosen.width, height: chosen.height };
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  return { width: even(width * scale), height: even(height * scale) };
}

/** 整個前景畫面（還沒裁邊）放在哪裡，以及裁完看得到的範圍。 */
export function placeFront(front: Size, canvas: Size, { edges, scale, x, y }: Pick<KeyLook, 'edges' | 'scale' | 'x' | 'y'>): { whole: Box; shown: Box } {
  const [wide, tall] = [1 - (edges.left + edges.right) / 100, 1 - (edges.top + edges.bottom) / 100];
  // 裁掉上下時主角維持一樣大，只是少了邊。
  const height = (canvas.height * scale) / 100;
  const width = (height * front.width) / front.height;
  const shown = {
    width: width * wide, height: height * tall,
    x: canvas.width * (0.5 + x) - (width * wide) / 2,
    y: canvas.height * (1 + y) - height * tall,
  };
  return { shown, whole: { x: shown.x - (width * edges.left) / 100, y: shown.y - (height * edges.top) / 100, width, height } };
}

/** 兩個範圍重疊的部分，取整數；沒有重疊時是 null。 */
export function visiblePart(shown: Box, canvas: Size): Box | null {
  const [left, top] = [Math.max(0, Math.floor(shown.x)), Math.max(0, Math.floor(shown.y))];
  const [right, bottom] = [Math.min(canvas.width, Math.ceil(shown.x + shown.width)), Math.min(canvas.height, Math.ceil(shown.y + shown.height))];
  return right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top } : null;
}
