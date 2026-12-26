import { useEffect, useRef, useState } from 'react';
import { PDF_MAX_BYTES, PDF_MAX_FILES, PDF_MAX_OUTPUT_PAGES } from '../lib/pdf-limits';
import type { PdfPageItem } from '../lib/pdf-page-list';
import type { PdfPreview } from '../lib/pdf-preview';
import type { FormTraits } from './FormNote';

const MAX_UNDO = 50;

/** 逐頁調整的頁面清單、復原紀錄與縮圖。 */
export function usePdfPages() {
  const [pages, setPages] = useState<PdfPageItem[]>([]);
  /** 有簽章或表單欄位的檔案。 */
  const [forms, setForms] = useState(new Map<File, FormTraits>());
  const [history, setHistory] = useState<PdfPageItem[][]>([]);
  const previews = useRef(new Map<File, PdfPreview>());
  const nextId = useRef(0);

  function clearPreviews() {
    for (const preview of previews.current.values()) preview.close();
    previews.current.clear();
  }
  useEffect(() => clearPreviews, []);

  return {
    pages,
    forms: [...forms].flatMap(([file, traits]) => (pages.some((page) => page.file === file) ? [traits] : [])),
    canUndo: history.length > 0,
    change(next: PdfPageItem[]) {
      if (next === pages) return;
      setHistory([...history, pages].slice(-MAX_UNDO));
      setPages(next);
    },
    undo() {
      if (!history.length) return;
      setPages(history[history.length - 1]);
      setHistory(history.slice(0, -1));
    },
    clear() {
      clearPreviews();
      setForms(new Map());
      setPages([]);
      setHistory([]);
    },
    /** 任何一份打不開就全部不加入，並說明是哪一份。 */
    async add(files: File[]) {
      const total = [...new Set([...pages.map(({ file }) => file), ...files])];
      if (total.length > PDF_MAX_FILES || total.reduce((sum, file) => sum + file.size, 0) > PDF_MAX_BYTES) {
        throw new Error('最多 20 個檔案，合計不得超過 100 MB');
      }
      // 顯示頁面的元件較大，用到時才載入。
      const { openPdfPreview } = await import('../lib/pdf-preview');
      const opened: Array<[File, PdfPreview]> = [];
      try {
        for (const file of files) opened.push([file, await openPdfPreview(file)]);
        const added = opened.flatMap(([file, { pageCount }]) =>
          Array.from({ length: pageCount }, (_, page): PdfPageItem => ({ id: ++nextId.current, file, page, turn: 0 })));
        if (pages.length + added.length > PDF_MAX_OUTPUT_PAGES) {
          throw new Error(`最多 ${PDF_MAX_OUTPUT_PAGES} 頁，請先用「擷取 PDF 頁面」取出需要的頁`);
        }
        for (const [file, preview] of opened) previews.current.set(file, preview);
        setForms(new Map([...forms, ...opened.map(([file, { signed, hasForm }]) => [file, { name: file.name, signed, hasForm }] as const)]));
        setPages([...pages, ...added]);
        // 加入檔案後，先前的紀錄不含新的頁面，不能再復原。
        setHistory([]);
      } catch (error) {
        for (const [file, preview] of opened) {
          preview.close();
          previews.current.delete(file);
        }
        throw error;
      }
    },
    thumbnail: ({ file, page }: PdfPageItem, isWanted: () => boolean) =>
      previews.current.get(file)?.thumbnail(page, isWanted) ?? Promise.resolve(null),
  };
}
