import {
  AnnotationMode, getDocument, GlobalWorkerOptions, PasswordException, PDFWorker, Util,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import type { Size } from './crop-box';
import { toRun, type TextRun } from './pdf-text-pick';
import type { TextPiece } from './pdf-text';
import type { Pixels } from './page-look';
import { fontsIn, isDrawn, readMarks, type Area, type PageContent, type PdfFont } from './page-marks';
import type { PageLink } from './pdf-blocks';
import type { Figure } from './pdf-figures';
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

/** 要畫頁面上的哪些東西；沒有指定範圍時是整頁。 */
export interface PageLayer { area?: Area; /** 只畫這幾個指令，沒有畫到的地方是透明的。 */ only?: readonly number[]; /** 不畫這幾個指令。 */ except?: readonly number[]; /** 文字也畫。 */ text?: boolean; /** 一點有幾個像素。 */ density: number }
/** 投影片的圖片不必更大。 */
const LAYER_SIDE = 3000;

export interface PdfPreview {
  pageCount: number;
  /** 有數位簽章，改動後會失效。 */
  signed: boolean;
  /** 有可以直接輸入的表單欄位。 */
  hasForm: boolean;
  /** 頁面顯示的大小，單位是點（1/72 吋）。 */
  size: (page: number) => Promise<Size>;
  /** 頁面上橫排的文字在哪裡；掃描檔沒有文字，會是空的。 */
  text: (page: number) => Promise<TextRun[]>;
  /** 頁面上所有的文字，照檔案裡的順序；包括直書與斜的。 */
  pieces: (page: number) => Promise<TextPiece[]>;
  /** 每個字的位置與樣子，以及頁面上的線條、圖片與圖形；用來找表格與排版。 */
  marks: (page: number) => Promise<PageContent>;
  /** 連到網站的連結在頁面上的哪裡。 */
  links: (page: number) => Promise<PageLink[]>;
  /** 只畫頁面上的一張圖。 */
  figure: (page: number, figure: Figure, signal: AbortSignal) => Promise<Blob>;
  /** 頁面的一部分，不含文字；整塊都是同一個顏色時不給圖片。 */
  layer: (page: number, layer: PageLayer, signal: AbortSignal) => Promise<{ blob: Blob } | { color: string }>;
  /** 產生縮圖網址。輪到這一頁時如果已經捲走，就回傳 null 不畫。 */
  thumbnail: (page: number, isWanted: () => boolean) => Promise<string | null>;
  /** 以指定的解析度畫出整頁。 */
  image: (page: number, options: PageImageOptions, signal: AbortSignal) => Promise<PageImage>;
  /** 以指定的解析度畫出整頁，直接取得像素；`scale` 是一點（1/72 吋）幾個像素。 */
  pixels: (page: number, dpi: number, signal: AbortSignal) => Promise<Pixels & { scale: number }>;
  close: () => void;
}

/** 只要第一頁的縮圖、頁數與有沒有表單，看完就關掉，不佔記憶體。縮圖網址用完要自行釋放。 */
export async function readFirstPage(file: File, signal: AbortSignal): Promise<{ pageCount: number; url: string; signed: boolean; hasForm: boolean }> {
  const preview = await openPdfPreview(file);
  try {
    const { width, height } = await preview.size(0);
    const { blob } = await preview.image(0, { type: 'image/png', quality: 1, dpi: (72 * THUMBNAIL_SIDE) / Math.max(width, height) }, signal);
    return { pageCount: preview.pageCount, signed: preview.signed, hasForm: preview.hasForm, url: URL.createObjectURL(blob) };
  } finally {
    preview.close();
  }
}

class BundledData {
  async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
    const url = urlByName.get(filename);
    const response = url ? await fetch(url) : null;
    if (!response?.ok) throw new Error(`Missing PDF data: ${filename}`);
    return new Uint8Array(await response.arrayBuffer());
  }
}

/** 字的上緣與下緣離基線多遠，占字級的幾成。 */
const [ABOVE, BELOW] = [0.88, 0.2];
let ruler: CanvasRenderingContext2D | null | undefined;

const letterWidths = new Map<string, number>();
/** 一般字型裡這個字多寬，只看比例；PDF 只記整段的寬度，每個字在哪裡要照這個分。 */
export function letterWidth(letter: string, family = 'sans-serif'): number {
  const key = `${family}/${letter}`;
  let width = letterWidths.get(key);
  if (width === undefined) {
    ruler ??= document.createElement('canvas').getContext('2d');
    if (ruler) ruler.font = `100px ${family}`;
    width = ruler?.measureText(letter).width || 1;
    letterWidths.set(key, width);
  }
  return width;
}

/** 一段文字在頁面上的範圍；斜的與直排的回傳 null。PDF 只記整段的寬度，每個字照一般字型的比例分。 */
function runOf({ str, width, transform }: { str: string; width: number; transform: number[] }, view: number[], family: string): TextRun | null {
  const [a, b, c, d, x, y] = Util.transform(view, transform) as number[];
  const size = Math.hypot(c, d);
  if (!str.trim() || width <= 0 || !size || a <= 0 || Math.abs(b) > a * 0.05) return null;
  ruler ??= document.createElement('canvas').getContext('2d');
  if (ruler) ruler.font = `100px ${family}`;
  return toRun(str, { x, y: y - size * ABOVE, width, height: size * (ABOVE + BELOW) }, (letter) => ruler?.measureText(letter).width ?? 1);
}

let sharedWorker: PDFWorker | null = null;
/** 一次只畫一頁，避免大型掃描檔同時解碼而用光記憶體。 */
let queue: Promise<unknown> = Promise.resolve();

export async function openPdfPreview(file: File, /** 要知道字型的名稱，才分得出粗體與襯線。 */ fontNames = false): Promise<PdfPreview> {
  GlobalWorkerOptions.workerSrc = workerUrl;
  sharedWorker ??= new PDFWorker();
  const task = getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    worker: sharedWorker,
    BinaryDataFactory: BundledData,
    useWorkerFetch: false,
    fontExtraProperties: fontNames,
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
    const paint = async <T,>(
      index: number,
      scaleFor: (width: number, height: number) => number,
      finish: (canvas: HTMLCanvasElement) => T | Promise<T>,
      { clear = false, signal }: { clear?: boolean; signal?: AbortSignal } = {},
    ): Promise<T & Size> => {
      const page = await pdf.getPage(index + 1);
      const { width, height } = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: scaleFor(width, height) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const size = { width: canvas.width, height: canvas.height };
      // 只給畫布時 PDF.js 會用不透明的畫布，透明的地方變成黑色。
      const target = clear ? { canvas: null, canvasContext: canvas.getContext('2d')!, background: 'rgba(0, 0, 0, 0)' } : { canvas };
      const rendering = page.render({ ...target, viewport, annotationMode: AnnotationMode.ENABLE });
      const cancel = () => rendering.cancel();
      signal?.addEventListener('abort', cancel);
      try {
        await rendering.promise;
        return { ...await finish(canvas), ...size };
      } finally {
        signal?.removeEventListener('abort', cancel);
        canvas.width = canvas.height = 0;
        page.cleanup();
      }
    };
    const encode = (type?: string, quality?: number) => async (canvas: HTMLCanvasElement) => {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
      if (!blob) throw new Error('Cannot encode the page');
      return { blob };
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
      async text(index) {
        const page = await pdf.getPage(index + 1);
        const { transform } = page.getViewport({ scale: 1 });
        const { items, styles } = await page.getTextContent({ disableNormalization: true });
        return items.flatMap((item) => {
          const run = 'str' in item && !styles[item.fontName]?.vertical ? runOf(item, transform, styles[item.fontName]?.fontFamily ?? 'sans-serif') : null;
          return run ?? [];
        });
      },
      async pieces(index) {
        const page = await pdf.getPage(index + 1);
        const { transform } = page.getViewport({ scale: 1 });
        const { items, styles } = await page.getTextContent();
        page.cleanup();
        const pieces: TextPiece[] = [];
        for (const item of items) {
          if (!('str' in item) || !item.str) continue;
          // 單獨的空白接在前一段後面，位置不可靠。
          if (!item.str.trim()) {
            if (pieces.length) pieces.at(-1)!.text += ' ';
            continue;
          }
          const [a, b, c, d, x, y] = Util.transform(transform, item.transform) as number[];
          const vertical = styles[item.fontName]?.vertical === true;
          pieces.push({
            text: item.str, x: x!, y: y!, width: Math.abs(vertical ? item.height : item.width), size: Math.hypot(c!, d!),
            angle: (Math.atan2(b!, a!) * 180) / Math.PI + (vertical ? 90 : 0), family: styles[item.fontName]?.fontFamily,
          });
        }
        return pieces;
      },
      async marks(index) {
        const page = await pdf.getPage(index + 1);
        const list = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
        const fonts = new Map<string, PdfFont>();
        await Promise.all(fontsIn(list).map((name) => new Promise<void>((resolve) => {
          page.commonObjs.get(name, (font: PdfFont) => {
            fonts.set(name, font);
            resolve();
          });
        })));
        const marks = readMarks(list, page.getViewport({ scale: 1 }).transform, (name) => fonts.get(name));
        page.cleanup();
        return marks;
      },
      async links(index) {
        const page = await pdf.getPage(index + 1);
        const viewport = page.getViewport({ scale: 1 });
        const found = await page.getAnnotations() as Array<{ subtype?: string; url?: string; rect: number[] }>;
        return found.flatMap(({ subtype, url, rect: [left, bottom, right, top] }) => {
          if (subtype !== 'Link' || !url) return [];
          const [a, b] = [viewport.convertToViewportPoint(left!, bottom!), viewport.convertToViewportPoint(right!, top!)] as [number[], number[]];
          return { url, left: Math.min(a[0]!, b[0]!), right: Math.max(a[0]!, b[0]!), top: Math.min(a[1]!, b[1]!), bottom: Math.max(a[1]!, b[1]!) };
        });
      },
      figure(index, { left, top, right, bottom, labels, density, photo, only }, signal) {
        return enqueue(async () => {
          signal.throwIfAborted();
          const page = await pdf.getPage(index + 1);
          const [width, height] = [right - left, bottom - top];
          const { scale } = pageImageScale(width, height, 72 * Math.min(4, Math.max(2, density)));
          const viewport = page.getViewport({ scale, offsetX: -left * scale, offsetY: -top * scale });
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(width * scale));
          canvas.height = Math.max(1, Math.round(height * scale));
          const rendering = page.render({
            canvas, viewport, annotationMode: AnnotationMode.DISABLE,
            // 留在文章裡的字不要畫進圖片，不然會有兩份。
            operationsFilter: labels ? undefined : (at, list) => isDrawn(list, at, only),
          });
          const cancel = () => rendering.cancel();
          signal.addEventListener('abort', cancel);
          try {
            await rendering.promise;
            return (await encode(photo ? 'image/jpeg' : 'image/png', 0.92)(canvas)).blob;
          } finally {
            signal.removeEventListener('abort', cancel);
            canvas.width = canvas.height = 0;
            page.cleanup();
          }
        });
      },
      layer(index, { area, only, except, text = false, density }, signal) {
        return enqueue(async () => {
          signal.throwIfAborted();
          const page = await pdf.getPage(index + 1);
          const paper = page.getViewport({ scale: 1 });
          const { left, top, right, bottom } = area ?? { left: 0, top: 0, right: paper.width, bottom: paper.height };
          const [width, height] = [right - left, bottom - top];
          const { scale } = pageImageScale(width, height, 72 * Math.min(LAYER_SIDE / Math.max(width, height), Math.max(1, density)));
          const viewport = page.getViewport({ scale, offsetX: -left * scale, offsetY: -top * scale });
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(width * scale));
          canvas.height = Math.max(1, Math.round(height * scale));
          const context = canvas.getContext('2d', { willReadFrequently: true })!;
          const hidden = new Set(except);
          const rendering = page.render({
            canvas: null, canvasContext: context, viewport, annotationMode: AnnotationMode.DISABLE, background: only ? 'rgba(0, 0, 0, 0)' : '#ffffff',
            operationsFilter: text ? undefined : (at, list) => isDrawn(list, at, only, hidden),
          });
          const cancel = () => rendering.cancel();
          signal.addEventListener('abort', cancel);
          try {
            await rendering.promise;
            const pixels = new Uint32Array(context.getImageData(0, 0, canvas.width, canvas.height).data.buffer);
            if (!only && pixels.every((pixel) => pixel === pixels[0])) return { color: `#${[0, 8, 16].map((shift) => ((pixels[0]! >>> shift) & 255).toString(16).padStart(2, '0')).join('')}` };
            const [png, jpeg] = [(await encode('image/png')(canvas)).blob, only && pixels.some((pixel) => pixel >>> 24 < 255) ? null : (await encode('image/jpeg', 0.92)(canvas)).blob];
            // 色塊與線條存成 PNG 才乾淨，照片存成 JPEG 小得多。
            return { blob: jpeg && jpeg.size * 2 < png.size ? jpeg : png };
          } finally {
            signal.removeEventListener('abort', cancel);
            canvas.width = canvas.height = 0;
            page.cleanup();
          }
        });
      },
      thumbnail(page, isWanted) {
        return enqueue(async () => {
          const ready = urls.get(page);
          if (ready || closed || !isWanted()) return ready ?? null;
          const { blob } = await paint(page, (width, height) => THUMBNAIL_SIDE / Math.max(width, height), encode());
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
          }, encode(type, quality), { clear, signal });
          return { ...painted, ...fitted };
        });
      },
      pixels(page, dpi, signal) {
        return enqueue(async () => {
          signal.throwIfAborted();
          let scale = 1;
          const { data, width, height } = await paint(page, (width, height) => {
            scale = pageImageScale(width, height, dpi).scale;
            return scale;
          }, (canvas) => ({ data: canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data }), { signal });
          return { data, width, height, scale };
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
    throw new Error(`${file.name}：${error instanceof PasswordException ? '這份 PDF 有密碼或限制，請先用「PDF 解除密碼」' : '無法讀取 PDF，請檢查檔案是否完整'}`);
  }
}
