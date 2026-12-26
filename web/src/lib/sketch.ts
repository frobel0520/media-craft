/** 把照片畫成素描的樣子。 */
export const SKETCH_STYLES = [
  { id: 'none', label: '不用' },
  { id: 'pencil', label: '鉛筆' },
  { id: 'color', label: '彩色鉛筆' },
  { id: 'line', label: '線稿' },
] as const;
export type SketchStyle = (typeof SKETCH_STYLES)[number]['id'];

export interface Sketch {
  sketch: SketchStyle;
  /** 線條與陰影的濃淡，0 到 100。 */
  sketchDepth: number;
}

export const NO_SKETCH: Sketch = { sketch: 'none', sketchDepth: 50 };

/** 線條的粗細跟著圖片大小，縮小的預覽和原尺寸的輸出看起來才會一樣。 */
function radii(width: number, height: number): { fine: number; broad: number; stroke: number } {
  const side = Math.max(width, height);
  return { fine: Math.max(1, Math.round(side / 900)), broad: Math.max(2, Math.round(side / 220)), stroke: Math.max(1.6, side / 520) };
}

/** 模糊時要多看上下幾列。 */
export const sketchMargin = (width: number, height: number) => radii(width, height).broad * 3;

/** 平均左右各 `radius` 個；超出邊緣的當成和邊緣相同。 */
function averageRows(from: Float32Array, to: Float32Array, width: number, radius: number): void {
  const count = radius * 2 + 1;
  for (let row = 0; row < from.length; row += width) {
    const last = row + width - 1;
    let sum = from[row]! * (radius + 1);
    for (let step = 1; step <= radius; step++) sum += from[Math.min(last, row + step)]!;
    for (let at = row; at <= last; at++) {
      to[at] = sum / count;
      sum += from[Math.min(last, at + radius + 1)]! - from[Math.max(row, at - radius)]!;
    }
  }
}

/** 上下平均。一次處理一整列，照順序讀記憶體才快。 */
function averageColumns(from: Float32Array, to: Float32Array, width: number, radius: number): void {
  const count = radius * 2 + 1;
  const last = from.length - width;
  const sums = new Float64Array(width);
  for (let x = 0; x < width; x++) sums[x] = from[x]! * (radius + 1);
  for (let step = 1; step <= radius; step++) {
    const row = Math.min(last, step * width);
    for (let x = 0; x < width; x++) sums[x]! += from[row + x]!;
  }
  for (let row = 0; row <= last; row += width) {
    const [next, old] = [Math.min(last, row + (radius + 1) * width), Math.max(0, row - radius * width)];
    for (let x = 0; x < width; x++) {
      to[row + x] = sums[x]! / count;
      sums[x]! += from[next + x]! - from[old + x]!;
    }
  }
}

/** 連續平均三次，接近高斯模糊，時間和範圍大小無關。 */
export function smooth(values: Float32Array, width: number, radius: number): Float32Array {
  let [from, to] = [values.slice(), new Float32Array(values.length)];
  for (let pass = 0; pass < 3; pass++) {
    averageRows(from, to, width, radius);
    averageColumns(to, from, width, radius);
  }
  return from;
}

/** 每個位置固定的亂數，0 到 1；同一張圖每次的筆觸都一樣。 */
function random(x: number, y: number): number {
  let hash = Math.imul(x, 374_761_393) + Math.imul(y, 668_265_263);
  hash = Math.imul(hash ^ (hash >>> 13), 1_274_126_177);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4_294_967_296;
}

/** 亂數之間平順地連起來。 */
function noise(x: number, y: number): number {
  const [left, top] = [Math.floor(x), Math.floor(y)];
  const [dx, dy] = [x - left, y - top].map((part) => part * part * (3 - 2 * part)) as [number, number];
  const upper = random(left, top) * (1 - dx) + random(left + 1, top) * dx;
  const lower = random(left, top + 1) * (1 - dx) + random(left + 1, top + 1) * dx;
  return upper * (1 - dy) + lower * dy;
}

const DIAGONAL = Math.SQRT1_2;
/** 一筆的長度是粗細的幾倍。 */
const LENGTH = 22;
/** 暗部的雜訊不該變成線條，所以比較前先都加上這麼多。 */
const LIFT = 24;
/** 線條的深淺先算成表，比每一點都算次方快。 */
const STEPS = 4096;

/**
 * 比周圍暗的地方畫成線條，暗的地方再加上斜的筆觸。`top` 是這段像素在整張圖片的第幾列。
 * 透明的地方當成白紙，但透明度不變。
 */
export function sketchPixels({ data, width, height }: ImageData, { sketch, sketchDepth }: Sketch, top: number, wholeHeight: number): void {
  if (sketch === 'none') return;
  const { fine, broad, stroke } = radii(width, wholeHeight);
  const luma = new Float32Array(width * height);
  for (let at = 0; at < luma.length; at++) {
    const cover = data[at * 4 + 3]! / 255;
    luma[at] = (0.2126 * data[at * 4]! + 0.7152 * data[at * 4 + 1]! + 0.0722 * data[at * 4 + 2]!) * cover + 255 * (1 - cover);
  }
  const near = smooth(luma, width, fine);
  const around = smooth(luma, width, broad);
  const depth = 0.35 + (sketchDepth / 100) * 1.3;
  const shading = sketch === 'line' ? 0 : depth;
  const [thinLine, wideLine] = [2.2, 4.5].map((power) => Float32Array.from({ length: STEPS + 1 }, (_, step) => (step / STEPS) ** (power * depth))) as [Float32Array, Float32Array];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      if (!data[at * 4 + 3]) continue;
      const thin = Math.min(1, (luma[at]! + LIFT) / (near[at]! + LIFT));
      const wide = Math.min(1, (near[at]! + LIFT) / (around[at]! + LIFT));
      const line = thinLine[Math.round(thin * STEPS)]! * wideLine[Math.round(wide * STEPS)]!;
      const dark = 1 - near[at]! / 255;
      const grain = sketch === 'line' ? 0
        : noise(((x - top - y) * DIAGONAL) / stroke, ((x + top + y) * DIAGONAL) / (stroke * LENGTH));
      if (sketch === 'color') {
        // 顏色塗得不滿，筆觸之間露出白紙；越暗的地方塗得越滿。
        const cover = Math.min(1, 0.2 + 0.15 * depth + 0.8 * grain + 0.25 * dark);
        const [before, after] = [luma[at]! * 0.72 + 71, near[at]! * 0.72 + 71];
        for (let channel = at * 4; channel < at * 4 + 3; channel++) {
          const vivid = Math.min(255, Math.max(0, after + (data[channel]! * 0.72 + 71 - before) * 1.6));
          data[channel] = (255 - (255 - vivid) * cover) * line;
        }
      } else {
        const shade = Math.min(0.92, shading * dark * (0.75 * dark * (0.45 + 1.1 * grain) + 0.12 * grain));
        const value = 255 * line * (1 - shade);
        data[at * 4] = data[at * 4 + 1] = data[at * 4 + 2] = value;
      }
    }
  }
}
