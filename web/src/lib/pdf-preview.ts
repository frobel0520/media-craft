import {
  AnnotationMode, getDocument, GlobalWorkerOptions, PasswordException, PDFWorker,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import type { Size } from './crop-box';
import { pageImageScale, type PageImage, type PageImageOptions } from './pdf-page-image';

/** 掃描檔的影像解碼器、沒有內嵌字型時的字元對照表，以及勾選與數學符號字型。缺了這些，頁面會空白或畫錯符號。 */
const DATA_URLS = import.meta.glob<string>(
  [
    '/node_modules/pdfjs-dist/cmaps/*.bcmap',
    '/node_modules/pdfjs-dist/wasm/{jbig2,openjpeg,qcms_bg}.wasm',
    '/node_modules/pdfjs-dist/standard_fonts/Foxit{Dingbats,Symbol}.pfb',
  ],
  { query: '?url&no-inline', import: 'default', eager: true },
);
const urlByName = new Map(Object.entries(DATA_URLS).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1), url]));

/** 畫面上最大 160 px，高解析度螢幕要兩倍。 */
const THUMBNAIL_SIDE = 320;

export interface PdfPreview {
  pageCount: number;
  /** 有數位簽章，改動後會失效。 */
  signed: boolean;
  /** 有可以直接輸入的表單欄位。 */
  hasForm: boolean;
  /** 頁面顯示的大小，單位是點（1/72 吋）。 */
  size: (page: number) => Promise<Size>;
  /** 產生縮圖網址。輪到這一頁時如果已經捲走，就回傳 null 不畫。 */
  thumbnail: (page: number, isWanted: () => boolean) => Promise<string | null>;
  /** 以指定的解析度畫出整頁。 */
  image: (page: number, options: PageImageOptions, signal: AbortSignal) => Promise<PageImage>;
  close: () => void;
}

class BundledData {
  async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
    const url = urlByName.get(filename);
    const response = url ? await fetch(url) : null;
    if (!response?.ok) throw new Error(`Missing PDF data: ${filename}`);
    return new Uint8Array(await response.arrayBuffer());
  }
}

let sharedWorker: PDFWorker | null = null;
/** 一次只畫一頁，避免大型掃描檔同時解碼而用光記憶體。 */
let queue: Promise<unknown> = Promise.resolve();

/** `annotations`：要不要畫出註解與表單內容。輸出會移除它們時就不畫，看到的才會和結果一致。 */
export async function openPdfPreview(file: File, annotations = false): Promise<PdfPreview> {
  GlobalWorkerOptions.workerSrc = workerUrl;
  sharedWorker ??= new PDFWorker();
  const task = getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    worker: sharedWorker,
    BinaryDataFactory: BundledData,
    useWorkerFetch: false,
  });
  try {
    const pdf = await task.promise;
    // 只限制列印或編輯的檔案不用密碼就能看，但之後無法輸出，所以先擋下來。
    const { info } = await pdf.getMetadata();
    const { EncryptFilterName, IsAcroFormPresent, IsSignaturesPresent } = info as {
      EncryptFilterName?: string | null; IsAcroFormPresent?: boolean; IsSignaturesPresent?: boolean;
    };
    if (EncryptFilterName) throw new PasswordException('encrypted', 0);

    const urls = new Map<number, string>();
    let closed = false;
    const paint = async (
      index: number,
      scaleFor: (width: number, height: number) => number,
      output?: { type: string; quality: number; clear?: boolean; signal: AbortSignal },
    ) => {
      const page = await pdf.getPage(index + 1);
      const { width, height } = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: scaleFor(width, height) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const size = { width: canvas.width, height: canvas.height };
      // 只給畫布時 PDF.js 會用不透明的畫布，透明的地方變成黑色。
      const target = output?.clear ? { canvas: null, canvasContext: canvas.getContext('2d')!, background: 'rgba(0, 0, 0, 0)' } : { canvas };
      const rendering = page.render({ ...target, viewport, annotationMode: annotations ? AnnotationMode.ENABLE : AnnotationMode.DISABLE });
      const cancel = () => rendering.cancel();
      output?.signal.addEventListener('abort', cancel);
      try {
        await rendering.promise;
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, output?.type, output?.quality));
        if (!blob) throw new Error('Cannot encode the page');
        return { blob, ...size };
      } finally {
        output?.signal.removeEventListener('abort', cancel);
        canvas.width = canvas.height = 0;
        page.cleanup();
      }
    };
    const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
      const job = queue.then(work);
      queue = job.catch(() => undefined);
      return job;
    };
    return {
      pageCount: pdf.numPages,
      signed: IsSignaturesPresent === true,
      hasForm: IsAcroFormPresent === true,
      async size(page) {
        const { width, height } = (await pdf.getPage(page + 1)).getViewport({ scale: 1 });
        return { width, height };
      },
      thumbnail(page, isWanted) {
        return enqueue(async () => {
          const ready = urls.get(page);
          if (ready || closed || !isWanted()) return ready ?? null;
          const { blob } = await paint(page, (width, height) => THUMBNAIL_SIDE / Math.max(width, height));
          if (closed) return null;
          const url = URL.createObjectURL(blob);
          urls.set(page, url);
          return url;
        });
      },
      image(page, { type, dpi, quality, clear, large }, signal) {
        return enqueue(async () => {
          signal.throwIfAborted();
          let fitted = { scale: 1, reduced: false };
          const painted = await paint(page, (width, height) => {
            fitted = pageImageScale(width, height, dpi, large);
            return fitted.scale;
          }, { type, quality, clear, signal });
          return { ...painted, ...fitted };
        });
      },
      close() {
        closed = true;
        for (const url of urls.values()) URL.revokeObjectURL(url);
        urls.clear();
        void task.destroy();
      },
    };
  } catch (error) {
    void task.destroy();
    throw new Error(`${file.name}：${error instanceof PasswordException ? '不支援加密 PDF' : '無法讀取 PDF，請檢查檔案是否完整'}`);
  }
}
