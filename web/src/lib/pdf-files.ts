import { degrees, EncryptedPDFError, PDFDocument, PDFName, type PDFPage } from 'pdf-lib';
import { PDF_MAX_OUTPUT_PAGES, type PdfInput, type PdfPageEdit } from './pdf-limits';

export function parsePdfPages(range: string, count: number, limit: number): number[] {
  if (!range.trim()) {
    if (count > limit) throw new Error('輸出頁數超過上限');
    return Array.from({ length: count }, (_, i) => i);
  }
  const pages = new Set<number>();
  for (const part of range.split(',')) {
    const match = /^(\d+)\s*(?:-\s*(\d+))?$/.exec(part.trim());
    if (!match) throw new Error('頁碼格式不正確，請使用 1,3-5');
    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);
    if (first < 1 || first > last || last > count) {
      throw new Error(`頁碼必須在 1–${count} 之間，且範圍須由小到大`);
    }
    for (let page = first; page <= last; page++) {
      pages.add(page - 1);
      if (pages.size > limit) throw new Error('輸出頁數超過上限');
    }
  }
  return [...pages];
}

const openSource = async (file: File) => PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });

function copyPages(output: PDFDocument, source: PDFDocument, indices: number[]): Promise<PDFPage[]> {
  const pages = source.getPages();
  for (const index of indices) {
    // Drop these references before copying so their objects aren't imported.
    pages[index].node.delete(PDFName.of('Annots'));
    pages[index].node.delete(PDFName.of('AA'));
  }
  return output.copyPages(source, indices);
}

function describeFailure(file: File, error: unknown): Error {
  const message = error instanceof EncryptedPDFError
    ? '不支援加密 PDF'
    : error instanceof Error && /^(頁碼|輸出頁數)/.test(error.message)
      ? error.message : '無法讀取或複製 PDF，請檢查檔案是否完整';
  return new Error(`${file.name}：${message}`);
}

async function finish(output: PDFDocument) {
  const pageCount = output.getPageCount();
  if (!pageCount) throw new Error('PDF 沒有可匯出的頁面');
  const buffer = new Uint8Array(await output.save()).buffer;
  return { buffer, pageCount };
}

export async function composePdf(inputs: PdfInput[]) {
  const output = await PDFDocument.create();
  for (const { file, range } of inputs) {
    try {
      const source = await openSource(file);
      const indices = parsePdfPages(range, source.getPageCount(), PDF_MAX_OUTPUT_PAGES - output.getPageCount());
      for (const page of await copyPages(output, source, indices)) output.addPage(page);
    } catch (error) {
      throw describeFailure(file, error);
    }
  }
  return finish(output);
}

/** 依指定的順序與角度輸出，頁面可以來自不同檔案。 */
export async function arrangePdf(files: File[], pages: PdfPageEdit[]) {
  if (pages.length > PDF_MAX_OUTPUT_PAGES) throw new Error('輸出頁數超過上限');
  const output = await PDFDocument.create();
  const copies = new Map<PdfPageEdit, PDFPage>();
  // 每份檔案只開一次，複製完需要的頁再開下一份。
  for (const [index, file] of files.entries()) {
    const wanted = pages.filter((edit) => edit.file === index);
    if (!wanted.length) continue;
    try {
      const copied = await copyPages(output, await openSource(file), wanted.map(({ page }) => page));
      wanted.forEach((edit, at) => copies.set(edit, copied[at]));
    } catch (error) {
      throw describeFailure(file, error);
    }
  }
  for (const edit of pages) {
    const page = copies.get(edit)!;
    page.setRotation(degrees((((page.getRotation().angle + edit.turn) % 360) + 360) % 360));
    output.addPage(page);
  }
  return finish(output);
}
