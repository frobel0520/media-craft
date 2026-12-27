import type { CropRatio, CropSelection, ProcessOptions } from '../types';
import { fromSelection, getCropPreset, reshapeBox, roundBox, type Size } from './crop-box';
import { isRaw } from './file-accept';
import { formatName } from './image-encoders';
import { straightenedSize } from './straighten';

export function isAcceptedImageFile(file: Pick<File, 'name' | 'type'>): boolean {
  return file.type.startsWith('image/') || isRaw(file) || /\.(jpe?g|png|webp|avif|gif|bmp|svg|ico|tiff?|ps[db])$/i.test(file.name);
}

const CROP_RATIOS: Record<Exclude<CropRatio, 'original'>, number> = {
  '1:1': 1,
  '4:3': 4 / 3,
  '16:9': 16 / 9,
  '3:2': 3 / 2,
  '9:16': 9 / 16,
};

export interface CropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

/**
 * Computes a centered crop rectangle for the requested aspect ratio.
 */
export function computeCropRect(srcWidth: number, srcHeight: number, ratio: CropRatio): CropRect {
  if (ratio === 'original' || srcWidth <= 0 || srcHeight <= 0) {
    return { sx: 0, sy: 0, sw: srcWidth, sh: srcHeight };
  }
  const targetRatio = CROP_RATIOS[ratio];
  const currentRatio = srcWidth / srcHeight;
  if (Math.abs(currentRatio - targetRatio) < 0.001) {
    return { sx: 0, sy: 0, sw: srcWidth, sh: srcHeight };
  }
  if (currentRatio > targetRatio) {
    const sw = Math.max(1, Math.round(srcHeight * targetRatio));
    const sx = Math.floor((srcWidth - sw) / 2);
    return { sx, sy: 0, sw, sh: srcHeight };
  }
  const sh = Math.max(1, Math.round(srcWidth / targetRatio));
  const sy = Math.floor((srcHeight - sh) / 2);
  return { sx: 0, sy, sw: srcWidth, sh };
}

export interface OutputPlan {
  /** 有轉正時，是轉正後圖片裡的範圍。 */
  crop: CropRect;
  /** 轉正的角度，以及轉之前與之後的大小。 */
  tilt: { angle: number; from: Size; to: Size } | null;
  /** 轉 90 或 270 度時，輸出的寬高與裁切範圍互換。 */
  rotated: boolean;
  width: number;
  height: number;
}

type PlanOptions = Pick<ProcessOptions, 'cropRatio' | 'rotate' | 'sizeMode' | 'sizeValue' | 'outputFormat'>;

const ICO_MAX_SIDE = 256;

function sizeScale(width: number, height: number, { sizeMode, sizeValue }: PlanOptions): number {
  switch (sizeMode) {
    case 'original':
      return 1;
    case 'longest':
      return sizeValue / Math.max(width, height);
    case 'width':
      return sizeValue / width;
    case 'height':
      return sizeValue / height;
    case 'percent':
      return sizeValue / 100;
  }
}

function selectionRect(selection: CropSelection, image: Size): CropRect {
  let box = fromSelection(selection, image);
  const { output } = getCropPreset(selection.preset);
  // 固定輸出尺寸時，範圍的比例要完全相同，人像才不會變形。
  if (output) box = reshapeBox(box, output.width / output.height, image);
  const { x, y, width: sw, height: sh } = roundBox(box, image);
  return { sx: x, sy: y, sw, sh };
}

interface PlanExtras {
  crop?: CropSelection | null;
  /** 點陣圖放大只會變模糊，所以預設不放大；向量圖才需要。 */
  enlarge?: boolean;
}

/** 依裁切、旋轉與尺寸設定算出輸出大小。自己選的範圍優先於整批的裁切比例。 */
export function planOutput(
  srcWidth: number, srcHeight: number, options: PlanOptions, { crop: selection = null, enlarge = false }: PlanExtras = {},
): OutputPlan {
  const from = { width: srcWidth, height: srcHeight };
  const tilt = selection?.angle ? { angle: selection.angle, from, to: straightenedSize(from, selection.angle) } : null;
  const crop = selection
    ? selectionRect(selection, tilt?.to ?? from)
    : computeCropRect(srcWidth, srcHeight, options.cropRatio);
  const fixed = selection && getCropPreset(selection.preset).output;
  const upright = fixed ?? { width: crop.sw, height: crop.sh };
  const rotated = options.rotate === 90 || options.rotate === 270;
  const [width, height] = rotated ? [upright.height, upright.width] : [upright.width, upright.height];
  let scale = fixed ? 1 : sizeScale(width, height, options);
  if (!enlarge) scale = Math.min(1, scale);
  if (options.outputFormat === 'image/x-icon') scale = Math.min(scale, ICO_MAX_SIDE / Math.max(width, height));
  return {
    crop,
    tilt,
    rotated,
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Formats an output file name from a template supporting {name}, {width}, {height}, and {index}.
 */
export function formatOutputFileName(
  originalName: string,
  ext: string,
  template: string,
  meta: { width: number; height: number; index?: number },
): string {
  const base = originalName.replace(/\.[^/.]+$/, '') || 'image';
  const rawTemplate = template.trim() || '{name}-craft';
  const idx = String(meta.index ?? 1).padStart(2, '0');
  const tokens: Record<string, string> = {
    '{name}': base,
    '{width}': String(meta.width),
    '{height}': String(meta.height),
    '{index}': idx,
  };
  const rendered = rawTemplate.replace(/\{(?:name|width|height|index)\}/g, (token) => tokens[token]);
  const safe = rendered
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\.+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .trim();
  return `${safe || base}.${ext}`;
}

/** 輸出比原檔大時，說明原因與可以怎麼做。`reduced` 是已經減少過顏色，`exact` 是選了無損的 WebP。 */
export function explainLargerImage(mimeType: string, reduced: boolean, exact = false): string {
  if (exact) return '比原檔大：照片和雜點多的圖不適合存成無損的 WebP，想縮小請改選「限制檔案大小」或 JPEG。';
  if (mimeType === 'image/png') return `比原檔大：照片不適合存成 PNG，想縮小請改選 WebP 或 JPEG${reduced ? '' : '；截圖與圖示可以在「壓縮方式」選「減少顏色」'}。`;
  return ['image/bmp', 'image/x-icon'].includes(mimeType)
    ? `比原檔大：${formatName(mimeType)} 是無損格式，檔案通常比較大。想縮小請改選 WebP 或 JPEG。`
    : '比原檔大：原檔可能已經壓得很小。可以調低品質、縮小尺寸，或直接用原檔。';
}
