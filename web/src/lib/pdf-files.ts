import { degrees, PDFDocument, PDFName, type PDFPage, type PDFRef } from 'pdf-lib';
import { errorMessage } from './error-message';
import { formatBytes } from './format';
import { PDF_MAX_OUTPUT_PAGES, PDF_MERGE_MAX_PAGES, PDF_SPLIT_MAX_OUTPUT_BYTES, type PdfImageSize, type PdfInput, type PdfPageEdit } from './pdf-limits';
import { shownSize } from './pdf-page-box';
import { addPicturePage, readPicture } from './pdf-picture';
import { parsePdfPages, type PdfPart } from './pdf-range';
import { trimResources } from './pdf-resources';

const openSource = async (file: File) => PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });

function copyPages(output: PDFDocument, source: PDFDocument, indices: number[]): Promise<PDFPage[]> {
  const pages = source.getPages();
  for (const index of indices) {
    // 這幾項會連到別的頁面，不先拿掉就會整份一起複製。
    for (const key of ['Annots', 'AA', 'B']) pages[index].node.delete(PDFName.of(key));
    if (indices.length < pages.length) trimResources(pages[index].node);
  }
  return output.copyPages(source, indices);
}

/** 訊息可以直接顯示給使用者的問題。 */
export class PdfProblem extends Error {}

export function describePdfFailure(file: File, error: unknown): Error {
  // pdf-lib 的錯誤類別經過轉譯，instanceof 認不出來，只能看訊息。
  const message = error instanceof Error && /is encrypted/.test(error.message)
    ? '這份 PDF 有密碼或限制，請先用「PDF 解除密碼」'
    : error instanceof PdfProblem || (error instanceof Error && /^(頁碼|輸出頁數)/.test(error.message))
      ? error.message : '無法讀取 PDF，請檢查檔案是否完整';
  return new Error(`${file.name}：${message}`);
}

async function finish(output: PDFDocument) {
  const pageCount = output.getPageCount();
  if (!pageCount) throw new Error('沒有可以輸出的頁面');
  const buffer = new Uint8Array(await output.save()).buffer;
  return { buffer, pageCount };
}

/** 和這一頁看起來一樣大的白紙。 */
function addBlank(output: PDFDocument, like: PDFPage, turn = 0) {
  const { width, height } = shownSize(like);
  output.addPage(turn % 180 ? [height, width] : [width, height]);
}

interface MergeOptions {
  /** 最後一份以外都補成偶數頁，雙面列印時下一份才會從正面開始。連續的圖片算同一份。 */
  even?: boolean;
  /** 圖片的頁面多大。 */
  size?: PdfImageSize;
  /** 拿掉 JPEG 裡的拍攝地點等資訊。 */
  strip?: (bytes: Uint8Array) => Uint8Array;
  onProgress?: (done: number, total: number) => void;
}

/** 把 PDF 與圖片依序接成一份；圖片一張一頁。 */
export async function composePdf(inputs: PdfInput[], { even = false, size = 'a4', strip = (bytes) => bytes, onProgress }: MergeOptions = {}) {
  const output = await PDFDocument.create();
  const profiles = new Map<string, PDFRef>();
  for (const [index, { file, range, picture }] of inputs.entries()) {
    if (picture) {
      try {
        addPicturePage(output, await readPicture(file, strip), size, profiles);
      } catch (error) {
        throw new Error(`${file.name}：${errorMessage(error, '無法讀取圖片')}`);
      }
    } else {
      try {
        const source = await openSource(file);
        const indices = parsePdfPages(range, source.getPageCount(), PDF_MERGE_MAX_PAGES - output.getPageCount());
        for (const page of await copyPages(output, source, indices)) output.addPage(page);
      } catch (error) {
        throw describePdfFailure(file, error);
      }
    }
    const next = inputs[index + 1];
    // 前面每一份都補過，所以只要看總頁數是不是單數。
    if (even && next && !(picture && next.picture) && output.getPageCount() % 2) addBlank(output, output.getPage(output.getPageCount() - 1));
    onProgress?.(index + 1, inputs.length);
  }
  return finish(output);
}

/** 把一份 PDF 拆成好幾份。原檔只開一次。 */
export async function splitPdf(file: File, parts: PdfPart[], onProgress: (done: number, total: number) => void): Promise<ArrayBuffer[]> {
  try {
    const source = await openSource(file);
    const buffers: ArrayBuffer[] = [];
    let bytes = 0;
    for (const { first, last } of parts) {
      const output = await PDFDocument.create();
      const indices = Array.from({ length: last - first + 1 }, (_, index) => first + index);
      for (const page of await copyPages(output, source, indices)) output.addPage(page);
      const { buffer } = await finish(output);
      bytes += buffer.byteLength;
      if (bytes > PDF_SPLIT_MAX_OUTPUT_BYTES) {
        throw new PdfProblem(`拆開後合計超過 ${formatBytes(PDF_SPLIT_MAX_OUTPUT_BYTES)}，請先壓縮，或分幾次拆`);
      }
      buffers.push(buffer);
      onProgress(buffers.length, parts.length);
    }
    return buffers;
  } catch (error) {
    throw describePdfFailure(file, error);
  }
}

/** 依指定的順序與角度輸出，頁面可以來自不同檔案。 */
export async function arrangePdf(files: File[], pages: PdfPageEdit[]) {
  if (pages.length > PDF_MAX_OUTPUT_PAGES) throw new Error('輸出頁數超過上限');
  const output = await PDFDocument.create();
  const copies = new Map<PdfPageEdit, PDFPage>();
  const blanks = new Map<PdfPageEdit, PDFPage>();
  // 每份檔案只開一次，複製完需要的頁再開下一份。
  for (const [index, file] of files.entries()) {
    const wanted = pages.filter((edit) => edit.file === index);
    if (!wanted.length) continue;
    try {
      const source = await openSource(file);
      const filled = wanted.filter(({ blank }) => !blank);
      for (const edit of wanted) if (edit.blank) blanks.set(edit, source.getPage(edit.page));
      const copied = await copyPages(output, source, filled.map(({ page }) => page));
      filled.forEach((edit, at) => copies.set(edit, copied[at]));
    } catch (error) {
      throw describePdfFailure(file, error);
    }
  }
  for (const edit of pages) {
    const like = blanks.get(edit);
    if (like) {
      addBlank(output, like, edit.turn);
      continue;
    }
    const page = copies.get(edit)!;
    page.setRotation(degrees((((page.getRotation().angle + edit.turn) % 360) + 360) % 360));
    output.addPage(page);
  }
  return finish(output);
}
