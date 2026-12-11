export const PDF_MAX_FILES = 20;
export const PDF_MAX_BYTES = 32 * 1024 * 1024;
export const PDF_MAX_OUTPUT_PAGES = 400;
export const PDF_IMAGE_MAX_PIXELS = 16_000_000;
export const PDF_IMAGES_TOTAL_PIXELS = 40_000_000;
export const PDF_IMAGE_MAX_SIDE = 8192;

export type PdfInput = { file: File; range: string };
export type PdfImageSize = 'a4' | 'original';
export type PdfRequest =
  | { type: 'pages'; inputs: PdfInput[] }
  | { type: 'images'; files: File[]; size: PdfImageSize; wasmUrl: string };
export type PdfResponse =
  | { ok: true; buffer: ArrayBuffer; pageCount: number }
  | { ok: false; error: string };
