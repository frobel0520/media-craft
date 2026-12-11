export const PDF_MAX_FILES = 20;
export const PDF_MAX_BYTES = 32 * 1024 * 1024;
export const PDF_MAX_OUTPUT_PAGES = 400;

export type PdfInput = { file: File; range: string };
export type PdfResponse =
  | { ok: true; buffer: ArrayBuffer; pageCount: number }
  | { ok: false; error: string };
