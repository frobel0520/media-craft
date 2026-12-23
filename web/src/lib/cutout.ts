export const MODEL_SIDE = 320;
/** `input` 是縮成模型大小的照片，`photo` 是原本大小的像素。 */
export type CutoutRequest = { input: Uint8ClampedArray<ArrayBuffer>; photo: { data: Uint8ClampedArray<ArrayBuffer>; width: number; height: number } };
/** `alpha` 和照片一樣大；`colors` 是邊緣去掉舊背景色之後的照片。 */
export type CutoutResponse = { alpha: Uint8ClampedArray<ArrayBuffer>; colors: Uint8ClampedArray<ArrayBuffer> } | { error: string };

export function prepareInput(rgba: Uint8ClampedArray) {
  const count = rgba.length / 4;
  const input = new Float32Array(count * 3);
  const mean = [0.485, 0.456, 0.406];
  const deviation = [0.229, 0.224, 0.225];
  let peak = 1;
  for (let i = 0; i < rgba.length; i++) {
    if (i % 4 !== 3) peak = Math.max(peak, rgba[i]);
  }
  for (let channel = 0; channel < 3; channel++) {
    for (let i = 0; i < count; i++) {
      input[channel * count + i] = (rgba[i * 4 + channel] / peak - mean[channel]) / deviation[channel];
    }
  }
  return input;
}

export function alphaMask(scores: Float32Array) {
  let min = Infinity;
  let max = -Infinity;
  for (const score of scores) {
    min = Math.min(min, score);
    max = Math.max(max, score);
  }
  if (!Number.isFinite(max - min) || max - min < 0.001) {
    throw new Error('無法辨識主體，請改用主體更清楚的圖片');
  }
  // Suppress faint background noise while keeping intermediate edge coverage.
  return Uint8ClampedArray.from(scores, score => {
    const normalized = (score - min) / (max - min);
    return 255 * (normalized - 0.04) / 0.92;
  });
}
