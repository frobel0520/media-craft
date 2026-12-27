import type { Box } from './crop-box';
import type { InfoRow } from './file-info';
import type { BookmarkRow } from './pdf-bookmark-list';
import type { Bookmark } from './pdf-bookmarks';
import type { PdfSideBySide } from './pdf-side-by-side';
import type { PdfDrawing } from './pdf-drawing';
import type { PdfFoldPlan } from './pdf-fold';
import type { PdfMark } from './pdf-marks';
import type { FoundPictures } from './pdf-picture-list';
import type { PaperOptions } from './pdf-paper';
import type { PdfPart } from './pdf-range';
import type { PdfRedactedPage } from './pdf-redact';
import type { SeamOptions } from './pdf-seam';
import type { SheetPlan } from './pdf-sheets';
import type { PdfStamp } from './pdf-stamp';
import type { PosterPage } from './pdf-tiles';

/** 逐頁調整：每一頁都要畫縮圖，所以頁數比合併少。 */
export const PDF_MAX_FILES = 20;
export const PDF_MAX_BYTES = 100 * 1024 * 1024;
export const PDF_MAX_OUTPUT_PAGES = 400;
export const PDF_MERGE_MAX_FILES = 100;
export const PDF_MERGE_MAX_BYTES = 200 * 1024 * 1024;
export const PDF_MERGE_MAX_PAGES = 2000;
/** 轉圖片只讀不改，可以開比較大的檔案。 */
export const PDF_TO_IMAGE_MAX_BYTES = 100 * 1024 * 1024;
/** 只讀文字，不畫頁面，頁數可以比較多。 */
export const PDF_TEXT_MAX_BYTES = 200 * 1024 * 1024;
export const PDF_TEXT_MAX_PAGES = 2000;
/** 整份的文字與圖形要一起排版，頁數比只讀文字少。 */
export const PDF_WORD_MAX_BYTES = 100 * 1024 * 1024;
export const PDF_WORD_MAX_PAGES = 300;
/** 找標題要整份一起看，才知道哪些字比較大。 */
export const PDF_HEADINGS_MAX_PAGES = 1000;
/** 每一頁都要畫出來比對。 */
export const PDF_COMPARE_MAX_BYTES = 100 * 1024 * 1024;
export const PDF_COMPARE_MAX_PAGES = 500;
export const PDF_COMPRESS_MAX_BYTES = 100 * 1024 * 1024;
export const PDF_STAMP_MAX_BYTES = 100 * 1024 * 1024;
/** 帳單常常一次好幾個月。 */
export const PDF_UNLOCK_MAX_FILES = 50;
export const PDF_SPLIT_MAX_BYTES = 100 * 1024 * 1024;
export const PDF_SPLIT_MAX_PARTS = 400;
export const PDF_SPLIT_MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
/** 一次輸出的圖片總量，避免打包 ZIP 時記憶體不足。 */
export const PDF_TO_IMAGE_MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
export const PDF_IMAGE_MAX_PIXELS = 16_000_000;
export const PDF_IMAGE_MAX_SIDE = 8192;

export type PdfInput = { file: File; /** 要保留的頁碼；圖片只有一頁，不用填。 */ range: string; picture?: boolean; /** 從 SVG 做成的一頁，雙面列印時和圖片一樣接著排。 */ drawing?: boolean };
/** 順時針轉的角度。 */
export type PdfTurn = 0 | 90 | 180 | 270;
/** 輸出的一頁：第幾份檔案的第幾頁（從 0 起算），再多轉幾度。 */
export type PdfPageEdit = { file: number; page: number; turn: PdfTurn; /** 不放內容，只要一張和這一頁一樣大的白紙。 */ blank?: boolean };
/** 圖片的頁面：A4 跟著圖片直橫、A4 一律直式，或和圖片一樣大。 */
export type PdfImageSize = 'a4' | 'a4-portrait' | 'original';
export type PdfRequest =
  /** `even`：雙面列印時，每份檔案都從正面開始。 */
  | { type: 'merge'; inputs: PdfInput[]; even: boolean; /** 每個檔案加一個書籤，名稱是檔名。 */ titles?: boolean; size: PdfImageSize; wasmUrl: string }
  | { type: 'arrange'; files: File[]; pages: PdfPageEdit[] }
  | { type: 'unlock'; file: File; password: string };
/** 畫質優先、建議、檔案最小。 */
export type PdfCompressLevel = 'clear' | 'balanced' | 'small';
/** 依畫質壓縮，或壓到不超過指定的大小。 */
export type PdfCompressGoal = PdfCompressLevel | { targetBytes: number };
/** 指定大小的結果；`dpi` 是圖片放滿整頁時的解析度，沒有動到圖片時是 null。 */
export type PdfFit = { reached: boolean; dpi: number | null };
export type PdfCompressRequest = { type: 'compress'; file: File; goal: PdfCompressGoal };
export type PdfCompressResponse =
  | { ok: true; buffer: ArrayBuffer; pageCount: number; signed: boolean; fit: PdfFit | null }
  | { ok: false; error: string }
  | { ok: null; done: number; total: number };
export type PdfSplitRequest = { type: 'split'; file: File; parts: PdfPart[] };
export type PdfSplitResponse =
  | { ok: true; buffers: ArrayBuffer[] }
  | { ok: false; error: string }
  | { ok: null; done: number; total: number };
export type PdfPicturesRequest = { type: 'pictures'; file: File };
export type PdfPicturesResponse =
  | { ok: true } & FoundPictures
  | { ok: false; error: string }
  | { ok: null; done: number; total: number };
export type PdfInfoField = 'title' | 'author' | 'subject' | 'keywords';
export type PdfInfoTexts = Record<PdfInfoField, string>;
export interface PdfInfo {
  texts: PdfInfoTexts;
  /** 只能看或清除的資訊。 */
  rows: InfoRow[];
  /** 附件的檔名。 */
  attachments: string[];
  /** 表單欄位的數量。 */
  fields: number;
  /** 螢光筆、便利貼等註解的數量；連結不算。 */
  notes: number;
  /** 其中沒有存下外觀、不能固定在頁面上的數量。 */
  bare: number;
}
/** 沒有加密、有加密但不用密碼就能解除、打開要密碼，或打開不用密碼但限制了列印或編輯。 */
export type PdfLock = 'none' | 'free' | 'password' | 'limits';
export type PdfLockRequest = { type: 'read-lock'; file: File };
export type PdfLockResponse = { ok: true; lock: PdfLock } | { ok: false; error: string };
export type PdfOutlineRequest = { type: 'read-outline'; file: File };
export type PdfOutline = { bookmarks: Bookmark[]; /** 打開檔案時顯示書籤欄。 */ shown: boolean };
export type PdfOutlineResponse = { ok: true } & PdfOutline | { ok: false; error: string };
export type PdfInfoRequest = { type: 'read-info'; file: File };
export type PdfInfoResponse = { ok: true; info: PdfInfo } | { ok: false; error: string };
/** 表單欄位要不要變成固定的內容，以及註解要固定、移除還是保留。 */
export type PdfFlattenOptions = { fields: boolean; notes: 'fix' | 'remove' | 'keep' };
/** 簽名：把 PNG 蓋到頁面上。騎縫章：把一張 PNG 分給每一頁的紙邊。畫重點：存成註解，或固定在頁面上。頁碼與浮水印：依設定逐頁畫。塗黑：把頁面換成圖片。加密碼：整份加密。多頁合一：排到新的紙上。海報：一頁放大後分到好幾張紙。裁切：只留每一頁的一塊範圍，null 是不裁。紙張：每一頁改成同一種大小。文件資訊：改標題與作者，或全部清除。固定：表單與註解變成頁面的內容。灰階：去掉所有顏色。書籤：換成清單上的，`show` 是打開檔案時顯示書籤欄。比較：`file` 是舊的、`other` 是新的，左右放在一起並標出不同。 */
export type PdfEditRequest =
  | { type: 'stamp'; file: File; images: ArrayBuffer[]; stamps: PdfStamp[] }
  | { type: 'seam'; file: File; image: ArrayBuffer; options: SeamOptions }
  | { type: 'draw'; file: File; items: PdfDrawing[]; fixed: boolean }
  | { type: 'mark'; file: File; mark: PdfMark }
  | { type: 'redact'; file: File; pages: PdfRedactedPage[] }
  | { type: 'protect'; file: File; password: string }
  | { type: 'sheets'; file: File; plan: SheetPlan }
  | { type: 'poster'; file: File; posters: PosterPage[]; guides: boolean }
  | { type: 'crop'; file: File; boxes: Array<Box | null> }
  | { type: 'halve'; file: File; plan: PdfFoldPlan }
  | { type: 'paper'; file: File; options: PaperOptions }
  | { type: 'info'; file: File; texts: PdfInfoTexts; wipe: boolean }
  | { type: 'flatten'; file: File; options: PdfFlattenOptions }
  | { type: 'gray'; file: File }
  | { type: 'bookmarks'; file: File; rows: BookmarkRow[]; show: boolean }
  | { type: 'compare'; file: File; other: File; plan: PdfSideBySide };
export interface PdfGrayResult {
  /** 有沒有換掉任何顏色。 */
  changed: boolean;
  /** 蓋上去色圖層的頁數；裡面有不能逐一換算的顏色。 */
  covered: number;
  /** 註解還有顏色的頁數。 */
  notes: number;
}
export type PdfResponse =
  | { ok: true; buffer: ArrayBuffer; pageCount: number; gray?: PdfGrayResult; /** 解除密碼時：簽章會失效、原本限制列印或編輯。 */ signed?: boolean; limited?: boolean }
  | { ok: false; error: string };
export type PdfEditResponse = PdfResponse | { ok: null; done: number; total: number };
