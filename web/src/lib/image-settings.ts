import type { InspectReport, OutputFormat, ProcessOptions, SizeMode } from '../types';
import type { Feature } from './features';
import { formatBytes } from './format';
import { formatName } from './image-encoders';
import { PLAIN_LOOK, describeLook } from './picture-look';
import { SKETCH_STYLES, type Sketch } from './sketch';

/** 選壓縮時看不太出差別的品質。 */
const COMPRESS = { quality: 82, targetBytes: null, pngColors: 256, webpLossless: false };
/** 裁切、調色這類功能不是為了變小，盡量維持原本的畫質。 */
const KEEP = { quality: 92, targetBytes: null, pngColors: null, webpLossless: false };

export const DEFAULT_IMAGE_SETTINGS: ProcessOptions = {
  mode: 'compress',
  outputFormat: 'same',
  ...COMPRESS,
  sizeMode: 'original',
  sizeValue: 1920,
  rotate: 0,
  flipH: false,
  flipV: false,
  cropRatio: 'original',
  ...PLAIN_LOOK,
  fileNameTemplate: '{name}-craft',
};

/** 這兩種格式沒有壓縮，或尺寸固定，指定大小沒有意義。 */
const NO_TARGET_FORMATS: ReadonlyArray<ProcessOptions['outputFormat']> = ['image/bmp', 'image/x-icon'];

/** 指定大小只對能調整品質或尺寸的格式有效。 */
export const supportsTarget = ({ outputFormat }: Pick<ProcessOptions, 'outputFormat'>): boolean => !NO_TARGET_FORMATS.includes(outputFormat);

/** 選了這個功能，要替使用者先設好什麼。格式、尺寸、去雜訊、銳利度與素描已經自己選過的，照原本的。 */
function presetFor({ preset }: Feature, { outputFormat, sizeMode, denoise, sharpen, sketch }: ProcessOptions): Partial<ProcessOptions> {
  if (preset === 'compress') return COMPRESS;
  if (preset === 'png') return { outputFormat: 'image/png', ...COMPRESS };
  if (preset === 'convert' && outputFormat === 'same') return { outputFormat: 'image/jpeg' };
  if (preset === 'resize' && sizeMode === 'original') return { sizeMode: 'longest', sizeValue: 1920 };
  if (preset === 'noise' && denoise === 0) return { denoise: 50 };
  if (preset === 'sharpen' && sharpen === 0) return { sharpen: 40 };
  if (preset === 'sketch' && sketch === 'none') return { sketch: 'pencil' };
  return {};
}

/**
 * 換到另一個功能時的設定。手上沒有圖片，或帶著新檔案進來，就從頭開始；
 * 還在處理同一批圖片時，前面設好的都留著，才能一次做好幾件事。檔名規則是使用者的習慣，不動。
 */
export function settingsFor(feature: Feature, previous: ProcessOptions, fresh: boolean): ProcessOptions {
  const mode = feature.mode as ProcessOptions['mode'];
  if (mode === 'lossless-strip') return { ...previous, mode };
  const base = fresh ? { ...DEFAULT_IMAGE_SETTINGS, ...KEEP, fileNameTemplate: previous.fileNameTemplate } : previous;
  return { ...base, ...presetFor(feature, base), mode };
}

/** 存成無損的 WebP。瀏覽器自己不能存 WebP 時，只有這一種。 */
export const isExactWebp = ({ outputFormat, webpLossless }: Pick<ProcessOptions, 'outputFormat' | 'webpLossless'>, unsupported: readonly OutputFormat[]): boolean => (
  outputFormat === 'image/webp' && (webpLossless || unsupported.includes('image/webp')));

/** 這個瀏覽器選不了的格式；WebP 一定能存成無損的。 */
export const missingFormats = (unsupported: readonly OutputFormat[]): OutputFormat[] => unsupported.filter((type) => type !== 'image/webp');

/** 「跟原檔一樣」實際要存成什麼。null 是這個瀏覽器存不了，要看圖片：有透明存 PNG，沒有就存 JPEG。 */
export function sameFormat(format: InspectReport['format'], unsupported: readonly OutputFormat[]): OutputFormat | null {
  if (format === 'jpeg') return 'image/jpeg';
  if (format !== 'webp' && format !== 'avif') return 'image/png';
  const choices: OutputFormat[] = format === 'avif' ? ['image/avif', 'image/webp'] : ['image/webp'];
  return choices.find((type) => !unsupported.includes(type)) ?? null;
}

/** 這批圖片會不會存成 PNG，以及會不會存成可以調品質的格式；還沒讀到格式的先當成照片。 */
export function outputKinds(formats: ReadonlyArray<InspectReport['format'] | undefined>, unsupported: readonly OutputFormat[]): { png: boolean; lossy: boolean } {
  const types = formats.map((format) => (format ? sameFormat(format, unsupported) : 'image/jpeg'));
  return {
    png: types.some((type) => type === null || type === 'image/png'),
    lossy: types.length === 0 || types.some((type) => type !== 'image/png'),
  };
}

export const SIZE_MODES: ReadonlyArray<{ id: SizeMode; label: string }> = [
  { id: 'original', label: '維持原尺寸' },
  { id: 'longest', label: '指定最長邊' },
  { id: 'width', label: '指定寬度' },
  { id: 'height', label: '指定高度' },
  { id: 'percent', label: '依百分比縮小' },
];

export function describeSize({ sizeMode, sizeValue }: ProcessOptions): string {
  switch (sizeMode) {
    case 'original': return '維持原尺寸';
    case 'longest': return `最長邊 ${sizeValue} px`;
    case 'width': return `寬 ${sizeValue} px`;
    case 'height': return `高 ${sizeValue} px`;
    case 'percent': return `縮小到 ${sizeValue}%`;
  }
}

export function describeTurn({ cropRatio, rotate, flipH, flipV }: ProcessOptions): string {
  return [
    cropRatio !== 'original' && `裁成 ${cropRatio}`,
    rotate === 90 ? '右轉 90°' : rotate === 270 ? '左轉 90°' : rotate === 180 && '轉 180°',
    flipH && '水平翻轉',
    flipV && '垂直翻轉',
  ].filter(Boolean).join(' · ') || '維持原樣';
}

export function describeCompression(options: ProcessOptions, kinds: { png: boolean; lossy: boolean }, unsupported: readonly OutputFormat[] = []): string {
  const { outputFormat, targetBytes, quality, pngColors } = options;
  if (!supportsTarget(options)) return '不壓縮';
  if (targetBytes !== null) return `每張不超過 ${formatBytes(targetBytes)}`;
  if (isExactWebp(options, unsupported)) return 'WebP 無損';
  const png = outputFormat === 'same' ? kinds.png : outputFormat === 'image/png';
  const lossy = outputFormat === 'same' ? kinds.lossy : outputFormat !== 'image/png';
  return [lossy && `品質 ${quality}%`, png && (pngColors ? `PNG ${pngColors} 色` : 'PNG 無損')].filter(Boolean).join(' · ');
}

export const describeFormat = ({ outputFormat }: ProcessOptions): string => (outputFormat === 'same' ? '跟原檔一樣' : formatName(outputFormat));

/** 銳利度另外列出來，不算在調色裡。 */
export const describeColor = (options: ProcessOptions): string => describeLook({ ...options, sharpen: 0 });

export const describeSketch = ({ sketch, sketchDepth }: Sketch): string => (
  sketch === 'none' ? '不用' : `${SKETCH_STYLES.find(({ id }) => id === sketch)!.label} · 濃淡 ${sketchDepth}`);
