/** 每項 -100 到 100，0 是不調整。 */
export interface ColorAdjustment {
  brightness: number;
  contrast: number;
  saturation: number;
  /** 色溫，正的偏暖。 */
  warmth: number;
}

export const NO_ADJUSTMENT: ColorAdjustment = { brightness: 0, contrast: 0, saturation: 0, warmth: 0 };

/** 常用的組合；套用後仍可以微調。 */
export const COLOR_PRESETS: ReadonlyArray<ColorAdjustment & { label: string }> = [
  { label: '原色', ...NO_ADJUSTMENT },
  { label: '鮮明', brightness: 5, contrast: 15, saturation: 25, warmth: 0 },
  { label: '柔和', brightness: 8, contrast: -15, saturation: -10, warmth: 0 },
  { label: '暖色', brightness: 3, contrast: 5, saturation: 5, warmth: 20 },
  { label: '冷色', brightness: 3, contrast: 5, saturation: 0, warmth: -20 },
  { label: '復古', brightness: 8, contrast: -15, saturation: -35, warmth: 25 },
  { label: '黑白', brightness: 0, contrast: 10, saturation: -100, warmth: 0 },
];

const KEYS = ['brightness', 'contrast', 'saturation', 'warmth'] as const;

export const isSameColor = (a: ColorAdjustment, b: ColorAdjustment) => KEYS.every((key) => a[key] === b[key]);
export const hasAdjustment = (value: ColorAdjustment) => !isSameColor(value, NO_ADJUSTMENT);

export const signed = (value: number) => (value > 0 ? `+${value}` : String(value).replace('-', '−'));
export const warmthLabel = (warmth: number) => (warmth === 0 ? '0' : `${warmth > 0 ? '偏暖' : '偏冷'} ${Math.abs(warmth)}`);

export function adjustmentParts({ brightness, contrast, saturation, warmth }: ColorAdjustment): string[] {
  return [
    brightness && `亮度 ${signed(brightness)}`, contrast && `對比 ${signed(contrast)}`,
    saturation && (saturation === -100 ? '黑白' : `飽和度 ${signed(saturation)}`), warmth && warmthLabel(warmth),
  ].filter((part) => typeof part === 'string');
}

/** 收起來也看得到的說明，例如「亮度 +10 · 黑白」。 */
export const describeAdjustment = (value: ColorAdjustment) => adjustmentParts(value).join(' · ') || '原色';

/** 每個亮度（0–255）調整後的值。亮度用曲線而不是直接加減，最暗和最亮的地方才不會糊成一片。 */
export function toneCurve({ brightness, contrast }: Pick<ColorAdjustment, 'brightness' | 'contrast'>): Float32Array {
  const power = 2 ** (-brightness / 100);
  const slope = 2 ** (contrast / 100);
  return Float32Array.from({ length: 256 }, (_, value) => (
    Math.min(255, Math.max(0, (((value / 255) ** power - 0.5) * slope + 0.5) * 255))
  ));
}

/** 色溫對紅、綠、藍的倍率；灰色的亮度不變。 */
export function warmthGains(warmth: number): [number, number, number] {
  const [red, blue] = [2 ** (warmth / 250), 2 ** (-warmth / 250)];
  const gray = 0.2126 * red + 0.7152 + 0.0722 * blue;
  return [red / gray, 1 / gray, blue / gray];
}

/** 直接改寫 RGBA 像素；透明度不變。色溫排在最後，黑白照片也能調成泛黃的樣子。 */
export function adjustPixels(data: Uint8ClampedArray, value: ColorAdjustment): void {
  const curve = toneCurve(value);
  const amount = 1 + value.saturation / 100;
  const [warmRed, warmGreen, warmBlue] = warmthGains(value.warmth);
  for (let at = 0; at < data.length; at += 4) {
    const red = curve[data[at]];
    const green = curve[data[at + 1]];
    const blue = curve[data[at + 2]];
    // 飽和度是離灰階多遠；灰階依眼睛對三色的敏感度加權。
    const gray = (0.2126 * red + 0.7152 * green + 0.0722 * blue) * (1 - amount);
    // 先限制在 0–255 再乘上色溫，和顯示卡的算法一樣。
    data[at] = Math.min(255, Math.max(0, gray + red * amount)) * warmRed;
    data[at + 1] = Math.min(255, Math.max(0, gray + green * amount)) * warmGreen;
    data[at + 2] = Math.min(255, Math.max(0, gray + blue * amount)) * warmBlue;
  }
}

/** 一次讀出的像素上限；大圖分段處理，才不會同時在記憶體裡放兩份。 */
const STRIP_PIXELS = 2_000_000;

export type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/**
 * 一段一段改寫畫布。`margin` 是計算時要多看上下幾列；`edit` 拿到的像素包含這些列，但只有中間的會寫回去。
 * 多看的列一定是還沒改過的，分段的接縫才看不出來。
 */
export function editCanvas(ctx: Context2D, margin: number, edit: (strip: ImageData, top: number) => void): void {
  const { width, height } = ctx.canvas;
  const rows = Math.max(1, margin, Math.floor(STRIP_PIXELS / width));
  let above = new Uint8ClampedArray(0);
  for (let top = 0; top < height; top += rows) {
    const [first, last] = [Math.max(0, top - margin), Math.min(height, top + rows)];
    const strip = ctx.getImageData(0, first, width, Math.min(height, last + margin) - first);
    strip.data.set(above);
    above = strip.data.slice((last - margin - first) * width * 4, (last - first) * width * 4);
    edit(strip, first);
    ctx.putImageData(strip, 0, first, 0, top - first, width, last - top);
  }
}

export function adjustCanvas(ctx: Context2D, value: ColorAdjustment): void {
  if (hasAdjustment(value)) editCanvas(ctx, 0, ({ data }) => adjustPixels(data, value));
}
