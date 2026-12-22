import {
  AnnotationMode, getDocument, GlobalWorkerOptions, PasswordException, PDFWorker,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

/** 掃描檔的影像解碼器，以及沒有內嵌字型時的字元對照表。缺了這些，頁面會看起來像空白。 */
const DATA_URLS = import.meta.glob<string>(
  ['/node_modules/pdfjs-dist/cmaps/*.bcmap', '/node_modules/pdfjs-dist/wasm/{jbig2,openjpeg,qcms_bg}.wasm'],
  { query: '?url&no-inline', import: 'default', eager: true },
);
const urlByName = new Map(Object.entries(DATA_URLS).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1), url]));

/** 畫面上最大 160 px，高解析度螢幕要兩倍。 */
const THUMBNAIL_SIDE = 320;

export interface PdfPreview {
  pageCount: number;
  /** 產生縮圖網址。輪到這一頁時如果已經捲走，就回傳 null 不畫。 */
  thumbnail: (page: number, isWanted: () => boolean) => Promise<string | null>;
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

export async function openPdfPreview(file: File): Promise<PdfPreview> {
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
    if ((info as { EncryptFilterName?: string | null }).EncryptFilterName) throw new PasswordException('encrypted', 0);

    const urls = new Map<number, string>();
    let closed = false;
    const draw = async (index: number): Promise<string> => {
      const page = await pdf.getPage(index + 1);
      const { width, height } = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: THUMBNAIL_SIDE / Math.max(width, height) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      // 輸出不含註解，縮圖也不畫，看到的才會和結果一致。
      await page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE }).promise;
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
      canvas.width = canvas.height = 0;
      page.cleanup();
      if (!blob) throw new Error('Cannot encode the thumbnail');
      return URL.createObjectURL(blob);
    };
    return {
      pageCount: pdf.numPages,
      thumbnail(page, isWanted) {
        const job = queue.then(async () => {
          const ready = urls.get(page);
          if (ready || closed || !isWanted()) return ready ?? null;
          const url = await draw(page);
          if (closed) {
            URL.revokeObjectURL(url);
            return null;
          }
          urls.set(page, url);
          return url;
        });
        queue = job.catch(() => undefined);
        return job;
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
