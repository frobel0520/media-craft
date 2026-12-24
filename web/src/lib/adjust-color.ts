/** 每項 -100 到 100，0 是不調整。 */
export interface ColorAdjustment {
  brightness: number;
  contrast: number;
  saturation: number;
}

export const NO_ADJUSTMENT: ColorAdjustment = { brightness: 0, contrast: 0, saturation: 0 };

/** 常用的組合；套用後仍可以微調。 */
export const COLOR_PRESETS: ReadonlyArray<ColorAdjustment & { label: string }> = [
  { label: '原色', ...NO_ADJUSTMENT },
  { label: '鮮明', brightness: 5, contrast: 15, saturation: 25 },
  { label: '柔和', brightness: 8, contrast: -15, saturation: -10 },
  { label: '黑白', brightness: 0, contrast: 10, saturation: -100 },
];

const KEYS = ['brightness', 'contrast', 'saturation'] as const;
const NAMES: Record<(typeof KEYS)[number], string> = { brightness: '亮度', contrast: '對比', saturation: '飽和度' };

export const isSameColor = (a: ColorAdjustment, b: ColorAdjustment) => KEYS.every((key) => a[key] === b[key]);
export const hasAdjustment = (value: ColorAdjustment) => !isSameColor(value, NO_ADJUSTMENT);

/** 收起來也看得到的說明，例如「亮度 +10 · 黑白」。 */
export function describeAdjustment(value: ColorAdjustment): string {
  const parts = KEYS.filter((key) => value[key] !== 0)
    .map((key) => (key === 'saturation' && value[key] === -100 ? '黑白' : `${NAMES[key]} ${value[key] > 0 ? '+' : '−'}${Math.abs(value[key])}`));
  return parts.join(' · ') || '原色';
}

/** 每個亮度（0–255）調整後的值。亮度用曲線而不是直接加減，最暗和最亮的地方才不會糊成一片。 */
export function toneCurve({ brightness, contrast }: ColorAdjustment): Float32Array {
  const power = 2 ** (-brightness / 100);
  const slope = 2 ** (contrast / 100);
  return Float32Array.from({ length: 256 }, (_, value) => (
    Math.min(255, Math.max(0, (((value / 255) ** power - 0.5) * slope + 0.5) * 255))
  ));
}

/** 直接改寫 RGBA 像素；透明度不變。 */
export function adjustPixels(data: Uint8ClampedArray, value: ColorAdjustment): void {
  const curve = toneCurve(value);
  const amount = 1 + value.saturation / 100;
  for (let at = 0; at < data.length; at += 4) {
    const red = curve[data[at]];
    const green = curve[data[at + 1]];
    const blue = curve[data[at + 2]];
    // 飽和度是離灰階多遠；灰階依眼睛對三色的敏感度加權。
    const gray = (0.2126 * red + 0.7152 * green + 0.0722 * blue) * (1 - amount);
    data[at] = gray + red * amount;
    data[at + 1] = gray + green * amount;
    data[at + 2] = gray + blue * amount;
  }
}

/** 一次讀出的像素上限；大圖分段處理，才不會同時在記憶體裡放兩份。 */
const STRIP_PIXELS = 2_000_000;

export function adjustCanvas(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, value: ColorAdjustment): void {
  if (!hasAdjustment(value)) return;
  const { width, height } = ctx.canvas;
  const rows = Math.max(1, Math.floor(STRIP_PIXELS / width));
  for (let top = 0; top < height; top += rows) {
    const strip = ctx.getImageData(0, top, width, Math.min(rows, height - top));
    adjustPixels(strip.data, value);
    ctx.putImageData(strip, 0, top);
  }
}
