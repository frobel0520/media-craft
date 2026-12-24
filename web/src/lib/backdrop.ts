import type { Box, Size } from './crop-box';
import { boxMean } from './cutout-refine';

interface Pixels extends Size {
  data: Uint8ClampedArray;
}

/** 照片放到新背景上的位置：左上角與縮放倍率。 */
export interface Placement {
  x: number;
  y: number;
  scale: number;
}

/** 比這個還淡的不算主體，免得一點殘影就把範圍撐大。 */
const VISIBLE = 32;

/** 遮罩裡主體占的範圍；全部擦掉時是 null。 */
export function subjectBounds({ data, width, height }: Pixels): Box | null {
  let [left, top, right, bottom] = [width, height, -1, -1];
  for (let y = 0, at = 3; y < height; y++) {
    for (let x = 0; x < width; x++, at += 4) {
      if (data[at] < VISIBLE) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      bottom = y;
    }
  }
  return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

/** 一開始的位置：整張照片放得進新背景，靠下置中。照片底部切到的身體，才不會浮在半空中。 */
export function placeOn(photo: Size, scenery: Size): Placement {
  const scale = Math.min(scenery.width / photo.width, scenery.height / photo.height);
  return { x: (scenery.width - photo.width * scale) / 2, y: scenery.height - photo.height * scale, scale };
}

/** 主體在新背景上的方框。 */
export const placedBox = (bounds: Box, { x, y, scale }: Placement): Box => ({
  x: x + bounds.x * scale, y: y + bounds.y * scale, width: bounds.width * scale, height: bounds.height * scale,
});

/** 拖曳方框之後，照片的新位置。 */
export function placementOf(box: Box, bounds: Box): Placement {
  const scale = box.width / bounds.width;
  return { x: box.x - bounds.x * scale, y: box.y - bounds.y * scale, scale };
}

const PASSES = 3;
/** 三次平均合起來接近高斯模糊；換算成每次平均的半徑。 */
const boxRadius = (sigma: number) => Math.max(1, Math.round((Math.sqrt((12 * sigma * sigma) / PASSES + 1) - 1) / 2));

/** 模糊程度最大時，高斯模糊的標準差占長邊的比例。 */
const STRONGEST = 0.03;
/** 模糊過的畫面沒有細節，縮小計算再放大，看起來一樣而且快很多。 */
const GRID_SIGMA = 4.5;
const GRID_SIDE = 1024;

/** 計算模糊用的格子大小與半徑。`level` 是 1–100。 */
export function blurGrid({ width, height }: Size, level: number): Size & { radius: number } {
  const longest = Math.max(width, height);
  const sigma = (longest * STRONGEST * level) / 100;
  const scale = Math.min(1, GRID_SIGMA / sigma, GRID_SIDE / longest);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), radius: boxRadius(sigma * scale) };
}

/**
 * 把背景變模糊。`backdrop` 是挖掉主體的照片，不透明度代表那一格有多少是背景；
 * 只拿背景的顏色來平均，主體的顏色才不會在輪廓外糊成一圈。直接修改 `backdrop`，結果一律不透明。
 */
export function blurBackdrop({ data, width, height }: Pixels, radius: number): void {
  const size = width * height;
  const layers: Float32Array[] = [0, 1, 2, 3].map(() => new Float32Array(size));
  const total = [0, 0, 0, 0];
  for (let cell = 0; cell < size; cell++) {
    const share = data[cell * 4 + 3] / 255;
    for (let layer = 0; layer < 4; layer++) {
      layers[layer][cell] = layer < 3 ? data[cell * 4 + layer] * share : share;
      total[layer] += layers[layer][cell];
    }
  }
  const [red, green, blue, weight] = layers.map((layer) => {
    for (let pass = 0; pass < PASSES; pass++) layer = boxMean(layer, width, height, radius);
    return layer;
  });
  // 附近完全沒有背景的地方（主體中間）用平均的顏色；整張都沒有背景時用白色。
  const plain = total[3] ? total.map((sum) => sum / total[3]) : [255, 255, 255];
  for (let cell = 0; cell < size; cell++) {
    const share = weight[cell];
    const known = share > 0.001;
    data[cell * 4] = known ? red[cell] / share : plain[0];
    data[cell * 4 + 1] = known ? green[cell] / share : plain[1];
    data[cell * 4 + 2] = known ? blue[cell] / share : plain[2];
    data[cell * 4 + 3] = 255;
  }
}
