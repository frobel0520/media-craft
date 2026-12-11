import { EncryptedPDFError, PDFDocument, PDFName } from 'pdf-lib';
import { PDF_MAX_OUTPUT_PAGES, type PdfInput } from './pdf-limits';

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

export async function composePdf(inputs: PdfInput[]) {
  const output = await PDFDocument.create();
  for (const { file, range } of inputs) {
    try {
      const source = await PDFDocument.load(await file.arrayBuffer(), {
        updateMetadata: false,
      });
      const indices = parsePdfPages(range, source.getPageCount(), PDF_MAX_OUTPUT_PAGES - output.getPageCount());
      const pages = source.getPages();
      for (const index of indices) {
        // Drop these references before copying so their objects aren't imported.
        pages[index].node.delete(PDFName.of('Annots'));
        pages[index].node.delete(PDFName.of('AA'));
      }
      for (const page of await output.copyPages(source, indices)) output.addPage(page);
    } catch (error) {
      const message = error instanceof EncryptedPDFError
        ? '不支援加密 PDF'
        : error instanceof Error && /^(頁碼|輸出頁數)/.test(error.message)
          ? error.message : '無法讀取或複製 PDF，請檢查檔案是否完整';
      throw new Error(`${file.name}：${message}`);
    }
  }
  const pageCount = output.getPageCount();
  if (!pageCount) throw new Error('PDF 沒有可匯出的頁面');
  const buffer = new Uint8Array(await output.save()).buffer;
  return { buffer, pageCount };
}
