import type { SvgSettings } from './lib/svg-settings';
import type { FaviconOptions } from './lib/favicon-kit';
import type { PictureLook } from './lib/picture-look';

export type OutputFormat =
  | 'image/webp'
  | 'image/jpeg'
  | 'image/png'
  | 'image/avif'
  | 'image/bmp'
  | 'image/x-icon';

export type ProcessMode = 'compress' | 'lossless-strip';
export type RotationDeg = 0 | 90 | 180 | 270;
/** 縮小圖片的方式；original 是維持原尺寸。 */
export type SizeMode = 'original' | 'longest' | 'width' | 'height' | 'percent';
/** 整批套用的置中裁切。 */
export type CropRatio = 'original' | '1:1' | '4:3' | '16:9' | '3:2' | '9:16';
/** 單張裁切時可以固定的比例與證件照尺寸。 */
export type CropPresetId =
  | 'free' | 'source' | '1:1' | '4:3' | '3:4' | '3:2' | '2:3' | '16:9' | '9:16'
  | 'id-2in' | 'id-1in' | 'id-us';

/** 自己選的裁切範圍，位置與寬高都是占轉正後圖片的比例（0..1）。 */
export interface CropSelection {
  /** 轉正的角度，順時針是正的；0 是不轉。 */
  angle: number;
  x: number;
  y: number;
  width: number;
  height: number;
  preset: CropPresetId;
}

export interface InspectReport {
  format: 'jpeg' | 'png' | 'webp' | 'avif' | 'heic' | 'gif' | 'bmp' | 'svg' | 'ico' | 'tiff' | 'psd' | 'unknown';
  mimeType: string;
  byteLength: number;
  width: number | null;
  height: number | null;
  hasExif: boolean;
  hasGps: boolean;
  hasXmp: boolean;
  hasIcc: boolean;
  hasComments: boolean;
  hasPrivacyRisk: boolean;
  metadataBytes: number;
  cameraMake: string | null;
  cameraModel: string | null;
  software: string | null;
  dateTime: string | null;
  /** 檔案裡寫的 dpi；很多手機一律寫 72，沒有特別的意思。 */
  dpi: number | null;
  tagsFound: string[];
  /** 拍攝設定；分數維持分子與分母。 */
  shot: {
    exposure: [number, number] | null;
    aperture: [number, number] | null;
    iso: number | null;
    focalLength: [number, number] | null;
    focalLength35mm: number | null;
    lens: string | null;
    /** 緯度與經度，單位是百萬分之一度；南緯與西經是負的。 */
    location: [number, number] | null;
  };
}

export interface ProcessOptions extends PictureLook {
  mode: ProcessMode;
  /** same 是每張都跟原檔一樣，處理時才決定。 */
  outputFormat: OutputFormat | 'same';
  quality: number; // 10..100
  /** 有值時改為自動找出品質與尺寸，讓每張不超過這個大小。 */
  targetBytes: number | null;
  /** 只對 PNG 有效：最多幾種顏色，null 是不減少。 */
  pngColors: number | null;
  /** 只對 WebP 有效：每個像素都不變。 */
  webpLossless: boolean;
  sizeMode: SizeMode;
  sizeValue: number; // px，或 percent 時為 1..100
  rotate: RotationDeg;
  flipH: boolean;
  flipV: boolean;
  cropRatio: CropRatio;
  fileNameTemplate: string;
}

/** 指定檔案大小時，實際採用的設定。 */
export interface TargetOutcome {
  reached: boolean;
  /** 0..1；無損格式沒有品質設定。 */
  quality: number | null;
  /** PNG 減少到幾種顏色；null 是沒有減少。 */
  colors: number | null;
  /** 相對於設定尺寸的縮小比例，1 是沒有縮小。 */
  scale: number;
}

export interface ProcessedOutput {
  blob: Blob;
  url: string;
  fileName: string;
  width: number;
  height: number;
  byteLength: number;
  afterReport: InspectReport;
  target: TargetOutcome | null;
  durationMs: number;
}

export interface TaskWork {
  options: ProcessOptions;
  crop: CropSelection | null;
  index: number;
}

export interface ImageTask {
  id: string;
  file: File;
  previewUrl: string;
  status: 'idle' | 'processing' | 'done' | 'error';
  beforeReport: InspectReport | null;
  /** 有值時取代整批設定的裁切比例。 */
  crop: CropSelection | null;
  output: ProcessedOutput | null;
  /** 產生 output 時用的設定；和目前設定相同就不必重做。 */
  processedWith: TaskWork | null;
  /** 最近一次處理時用的設定，不論成功或失敗；同樣的設定不會自動再試。 */
  triedWith: TaskWork | null;
  error: string | null;
}

export type WorkerRequest =
  | { type: 'init'; wasmUrl: string }
  | { type: 'inspect'; id: string; buffer: ArrayBuffer }
  | {
      type: 'process';
      id: string;
      fileName: string;
      buffer: ArrayBuffer;
      options: ProcessOptions;
      crop: CropSelection | null;
      index: number;
    }
  | { type: 'zip'; id: string; files: Array<{ name: string; buffer: ArrayBuffer }> }
  | { type: 'encode-wav'; id: string; pcmBuffer: ArrayBuffer; sampleRate: number; channels: number }
  | { type: 'favicon-bundle'; id: string; buffer: ArrayBuffer; options: FaviconOptions }
  | { type: 'gif-optimize'; id: string; buffer: ArrayBuffer }
  | { type: 'svg-clean'; id: string; buffer: ArrayBuffer; settings: SvgSettings };

export type WorkerResponse =
  | { type: 'ready'; unsupported: OutputFormat[] }
  | { type: 'inspected'; id: string; report: InspectReport }
  | {
      type: 'processed';
      id: string;
      buffer: ArrayBuffer;
      mimeType: string;
      fileName: string;
      width: number;
      height: number;
      beforeReport: InspectReport;
      afterReport: InspectReport;
      target: TargetOutcome | null;
      durationMs: number;
    }
  | { type: 'zipped'; id: string; buffer: ArrayBuffer }
  | { type: 'wav-encoded'; id: string; buffer: ArrayBuffer }
  | { type: 'favicon-generated'; id: string; bundle: FaviconBundle }
  | { type: 'gif-optimized'; id: string; buffer: ArrayBuffer }
  | { type: 'svg-cleaned'; id: string; buffer: ArrayBuffer; report: SvgCleanReport }
  | { type: 'error'; id: string; message: string };

export interface FaviconBundle {
  files: Array<{ name: string; size: number; type: string; buffer: ArrayBuffer }>;
  manifest: string;
  zip: ArrayBuffer;
}

/** Report produced by the Rust SVG sanitizer (`media_core::svg`). */
export interface SvgCleanReport {
  inputBytes: number;
  outputBytes: number;
  removedActive: number;
  removedExternal: number;
  removedMetadata: number;
  hasViewBox: boolean;
}
