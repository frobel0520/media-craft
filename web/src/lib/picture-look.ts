import { adjustmentParts, adjustPixels, editCanvas, hasAdjustment, NO_ADJUSTMENT, type ColorAdjustment } from './adjust-color';
import { DENOISE_MARGIN, denoisePixels, measureNoise, strengthOf } from './photo-noise';
import { NO_SKETCH, sketchMargin, sketchPixels, type Sketch } from './sketch';

/** 圖片的調色，比影片多了幾項。 */
export interface PictureLook extends ColorAdjustment, Sketch {
  /** 去雜訊的強度，0 到 100。 */
  denoise: number;
  /** 0 到 100。 */
  sharpen: number;
  /** 0 到 100。 */
  vignette: number;
  negative: boolean;
}

export const PLAIN_LOOK: PictureLook = { ...NO_ADJUSTMENT, ...NO_SKETCH, denoise: 0, sharpen: 0, vignette: 0, negative: false };

/** 收起來也看得到的說明。 */
export const describeLook = (look: PictureLook) => [
  ...(look.negative ? ['負片'] : []), ...adjustmentParts(look),
  ...(look.sharpen ? [`銳利度 ${look.sharpen}`] : []), ...(look.vignette ? [`暗角 ${look.vignette}`] : []),
].join(' · ') || '原色';

function invert(data: Uint8ClampedArray): void {
  for (let at = 0; at < data.length; at += 4) {
    data[at] = 255 - data[at]!;
    data[at + 1] = 255 - data[at + 1]!;
    data[at + 2] = 255 - data[at + 2]!;
  }
}

/** 模糊的範圍跟著圖片大小，縮小的預覽和原尺寸的輸出看起來才會一樣。 */
export const sharpenRadius = (width: number, height: number) => Math.min(5, Math.max(0.6, Math.max(width, height) / 1600));

function kernel(radius: number): Float32Array {
  const half = Math.ceil(radius * 2.5);
  const weights = Float32Array.from({ length: half * 2 + 1 }, (_, at) => Math.exp(-((at - half) ** 2) / (2 * radius * radius)));
  const sum = weights.reduce((total, weight) => total + weight);
  return weights.map((weight) => weight / sum);
}

/** 差距太小的多半是雜訊，不加強。 */
const NOISE = 1.5;
/** 亮暗交界最多加強這麼多，邊緣才不會出現明顯的白邊。 */
const LIMIT = 48;

/** 每一列左右模糊；超出圖片的地方當成和邊緣相同。 */
function blurRows(values: Float32Array, width: number, weights: Float32Array): Float32Array {
  const half = (weights.length - 1) / 2;
  const result = new Float32Array(values.length);
  const line = new Float32Array(width + half * 2);
  for (let row = 0; row < values.length; row += width) {
    line.fill(values[row]!, 0, half);
    line.set(values.subarray(row, row + width), half);
    line.fill(values[row + width - 1]!, half + width);
    for (let x = 0; x < width; x++) {
      let sum = line[x + half]! * weights[half]!;
      for (let step = 1; step <= half; step++) sum += (line[x + half - step]! + line[x + half + step]!) * weights[half + step]!;
      result[row + x] = sum;
    }
  }
  return result;
}

/**
 * 加強和周圍的亮度差（unsharp mask）。只改亮度，顏色才不會跑掉；透明的地方不算在周圍裡，去背圖片的邊緣才不會變色。
 * 超出圖片的地方當成和邊緣相同。
 */
export function sharpenPixels({ data, width, height }: ImageData, sharpen: number, radius: number): void {
  const weights = kernel(radius);
  const half = (weights.length - 1) / 2;
  const luma = new Float32Array(width * height);
  let opaque = true;
  for (let at = 0; at < luma.length; at++) {
    luma[at] = 0.2126 * data[at * 4]! + 0.7152 * data[at * 4 + 1]! + 0.0722 * data[at * 4 + 2]!;
    if (data[at * 4 + 3] !== 255) opaque = false;
  }
  let [shown, alpha] = [luma, null as Float32Array | null];
  if (!opaque) {
    [shown, alpha] = [new Float32Array(luma.length), new Float32Array(luma.length)];
    for (let at = 0; at < luma.length; at++) {
      alpha[at] = data[at * 4 + 3]!;
      shown[at] = luma[at]! * alpha[at]!;
    }
  }
  const blurred = blurRows(shown, width, weights);
  const cover = alpha && blurRows(alpha, width, weights);
  const amount = sharpen / 50;
  const sums = new Float32Array(width);
  const covers = new Float32Array(width);
  // 一次加一整列，記憶體才是照順序讀，大圖可以快好幾倍。
  const gather = (from: Float32Array, y: number, into: Float32Array) => {
    const middle = weights[half]!;
    for (let x = 0; x < width; x++) into[x] = from[y * width + x]! * middle;
    for (let step = 1; step <= half; step++) {
      const weight = weights[half + step]!;
      const above = Math.max(0, y - step) * width;
      const below = Math.min(height - 1, y + step) * width;
      for (let x = 0; x < width; x++) into[x]! += (from[above + x]! + from[below + x]!) * weight;
    }
  };
  for (let y = 0; y < height; y++) {
    gather(blurred, y, sums);
    if (cover) gather(cover, y, covers);
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      if (alpha && !alpha[at]) continue;
      const difference = luma[at]! - (cover ? sums[x]! / covers[x]! : sums[x]!);
      const size = Math.min(LIMIT, (Math.abs(difference) - NOISE) * amount);
      if (size <= 0) continue;
      const change = difference < 0 ? -size : size;
      data[at * 4] += change;
      data[at * 4 + 1] += change;
      data[at * 4 + 2] += change;
    }
  }
}

/** 四個角落慢慢變暗；`top` 是這段像素在整張圖片的第幾列。 */
export function vignettePixels({ data, width, height }: ImageData, vignette: number, top: number, wholeHeight: number): void {
  for (let y = 0; y < height; y++) {
    const down = ((top + y + 0.5) / wholeHeight) * 2 - 1;
    for (let x = 0; x < width; x++) {
      const across = ((x + 0.5) / width) * 2 - 1;
      // 中心是 0，角落是 1。
      const far = Math.min(1, Math.max(0, (Math.sqrt((across * across + down * down) / 2) - 0.35) / 0.65));
      const light = 1 - (vignette / 100) * 0.75 * far * far * (3 - 2 * far);
      const at = (y * width + x) * 4;
      data[at] *= light;
      data[at + 1] *= light;
      data[at + 2] *= light;
    }
  }
}

export function applyLook(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, look: PictureLook): void {
  const { denoise, sharpen, vignette, negative, sketch } = look;
  const colored = hasAdjustment(look);
  if (!denoise && !colored && !sharpen && !vignette && !negative && sketch === 'none') return;
  const { width, height } = ctx.canvas;
  const radius = sharpenRadius(width, height);
  const noise = denoise ? measureNoise(ctx) : null;
  const margin = (noise ? DENOISE_MARGIN : 0) + (sharpen ? Math.ceil(radius * 2.5) : 0) + (sketch === 'none' ? 0 : sketchMargin(width, height));
  editCanvas(ctx, margin, (strip, top) => {
    if (noise) denoisePixels(strip, noise, strengthOf(denoise), top);
    if (negative) invert(strip.data);
    if (colored) adjustPixels(strip.data, look);
    if (sharpen) sharpenPixels(strip, sharpen, radius);
    sketchPixels(strip, look, top, height);
    if (vignette) vignettePixels(strip, vignette, top, height);
  });
}
