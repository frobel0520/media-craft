import type { PDFImage } from 'pdf-lib';
import type { Size } from './crop-box';
import { parsePdfPages } from './pdf-range';
import { shownSize } from './pdf-page-box';
import { editPdf, stampPage, type Placement } from './pdf-stamp';
import { layoutWatermark, type WatermarkOptions } from './watermark';

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export const NUMBER_FORMATS = [
  { id: 'plain', label: '1' },
  { id: 'dashes', label: '- 1 -' },
  { id: 'total', label: '1 / 10' },
  { id: 'page', label: '第 1 頁' },
  { id: 'page-total', label: '第 1 頁，共 10 頁' },
] as const;
export type NumberFormat = (typeof NUMBER_FORMATS)[number]['id'];

export const NUMBER_POSITIONS = [
  { id: 'bottom', label: '下方中間' }, { id: 'bottom-right', label: '右下' }, { id: 'bottom-left', label: '左下' },
  { id: 'top', label: '上方中間' }, { id: 'top-right', label: '右上' }, { id: 'top-left', label: '左上' },
] as const;
export type NumberPosition = (typeof NUMBER_POSITIONS)[number]['id'];

export interface PageNumberOptions {
  format: NumberFormat;
  position: NumberPosition;
  /** 字級，單位是點（1/72 吋）。 */
  size: number;
  /** 從第幾頁開始加，前面的封面與目錄不加；從 1 起算。 */
  from: number;
  /** 第一個號碼。 */
  first: number;
}

export type PdfMark =
  | { kind: 'number'; options: PageNumberOptions }
  | { kind: 'watermark'; options: WatermarkOptions; range: string };

/**
 * 一頁上的標記，長度單位是點。由一到多個小圖組成，同一種（`key`）在整份文件只存一張，
 * 所以頁碼每個字各自一張，浮水印則是整段文字一張。預覽與輸出都用這個畫。
 */
export interface PageMark {
  /** 每個小圖斜多少，單位是弧度，順時針為正。 */
  angle: number;
  pieces: Array<Placement & { key: string }>;
  /** 以原點為中心畫出一種小圖。 */
  draw: (context: Context2D, key: string) => void;
}

/** 頁碼離紙邊的距離，約 1 公分；印表機印得到，也不會壓到內文。 */
const EDGE = 28;
/** A3 的短邊。更大的頁面多半是照片轉成的，字要跟著放大才看得到。 */
const LARGE_PAGE = 842;

/** 這一頁的頁碼文字；不加頁碼的頁回傳 null。`page` 從 0 起算。 */
export function pageNumberText({ format, from, first }: PageNumberOptions, page: number, pageCount: number): string | null {
  const index = page - (from - 1);
  if (index < 0) return null;
  const number = first + index;
  const last = first + pageCount - from;
  switch (format) {
    case 'plain': return `${number}`;
    case 'dashes': return `- ${number} -`;
    case 'total': return `${number} / ${last}`;
    case 'page': return `第 ${number} 頁`;
    case 'page-total': return `第 ${number} 頁，共 ${last} 頁`;
  }
}

function numberMark(context: Context2D, sheet: Size, text: string, { position, size: points }: PageNumberOptions): PageMark {
  const enlarge = Math.max(1, Math.min(sheet.width, sheet.height) / LARGE_PAGE);
  const size = points * enlarge;
  const edge = EDGE * enlarge;
  const font = `${size}px system-ui, -apple-system, "Segoe UI", "Noto Sans TC", sans-serif`;
  context.save();
  context.font = font;
  const widths = [...text].map((letter) => context.measureText(letter).width);
  context.restore();
  const total = widths.reduce((sum, width) => sum + width, 0);
  let left = position.endsWith('left') ? edge : position.endsWith('right') ? sheet.width - edge - total : (sheet.width - total) / 2;
  const y = position.startsWith('top') ? edge : sheet.height - edge;
  const pieces: PageMark['pieces'] = [];
  for (const [index, key] of [...text].entries()) {
    const width = widths[index];
    // 有些字會超出自己的寬度一點，左右各留一些才不會被切掉。
    if (key !== ' ') pieces.push({ key, x: left + width / 2, y, width: width + size * 0.3, height: size * 1.5 });
    left += width;
  }
  return {
    angle: 0,
    pieces,
    draw(target, key) {
      target.save();
      target.font = font;
      target.textAlign = 'center';
      target.textBaseline = 'middle';
      target.fillStyle = '#202124';
      target.fillText(key, 0, 0);
      target.restore();
    },
  };
}

/** 這一頁要畫的標記；不必畫時回傳 null。`context` 只用來量文字寬度。 */
export function pageMark(context: Context2D, mark: PdfMark, sheet: Size, page: number, pageCount: number): PageMark | null {
  if (mark.kind === 'number') {
    const text = pageNumberText(mark.options, page, pageCount);
    return text === null ? null : numberMark(context, sheet, text, mark.options);
  }
  const { box, anchors, angle, draw } = layoutWatermark(context, sheet.width, sheet.height, mark.options);
  // 有些字會超出字級的範圍一點，四周留空間才不會被切掉。
  const width = box.width + box.height * 0.6;
  const height = box.height * 1.6;
  const reach = Math.hypot(width, height) / 2;
  const pieces = anchors
    .filter(({ x, y }) => x > -reach && y > -reach && x < sheet.width + reach && y < sheet.height + reach)
    .map(({ x, y }) => ({ key: '', x, y, width, height }));
  return { angle, pieces, draw };
}

/** 畫在預覽上；`context` 的單位要先換成點。 */
export function drawPageMark(context: Context2D, { angle, pieces, draw }: PageMark) {
  for (const { key, x, y } of pieces) {
    context.save();
    context.translate(x, y);
    context.rotate(angle);
    draw(context, key);
    context.restore();
  }
}

/** 每個字只存一張，可以用高解析度，放大或列印都清楚。 */
const DPI: Record<PdfMark['kind'], number> = { number: 600, watermark: 300 };
const MAX_SIDE = 3000;

async function toPng(mark: PageMark, { key, width, height }: PageMark['pieces'][number], dpi: number): Promise<ArrayBuffer> {
  const scale = Math.min(dpi / 72, MAX_SIDE / Math.max(width, height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('瀏覽器無法繪製圖片');
  context.translate(canvas.width / 2, canvas.height / 2);
  context.scale(canvas.width / width, canvas.height / height);
  mark.draw(context, key);
  return (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
}

/** 替 PDF 加上頁碼或浮水印，其餘內容原封不動。 */
export function markPdf(
  file: File, mark: PdfMark, onProgress: (done: number, total: number) => void,
  measure: Context2D = new OffscreenCanvas(1, 1).getContext('2d')!, render: typeof toPng = toPng,
) {
  return editPdf(file, async (document, pages) => {
    const wanted = (mark.kind === 'watermark' ? parsePdfPages(mark.range, pages.length, Infinity)
      : pages.map((_, index) => index).slice(mark.options.from - 1)).map((index) => ({ index, sheet: shownSize(pages[index]) }));
    // 從最大的頁面開始：浮水印的圖在這時畫好，小的頁面縮小使用，不會模糊。
    wanted.sort((a, b) => Math.min(b.sheet.width, b.sheet.height) - Math.min(a.sheet.width, a.sheet.height));
    const images = new Map<string, PDFImage>();
    for (const [done, { index, sheet }] of wanted.entries()) {
      if (done % 10 === 0) onProgress(done, wanted.length);
      const drawn = pageMark(measure, mark, sheet, index, pages.length)!;
      const byKey = new Map<string, PageMark['pieces']>();
      for (const piece of drawn.pieces) byKey.set(piece.key, [...(byKey.get(piece.key) ?? []), piece]);
      for (const [key, pieces] of byKey) {
        let image = images.get(key);
        if (!image) images.set(key, image = await document.embedPng(await render(drawn, pieces[0], DPI[mark.kind])));
        stampPage(pages[index], image, pieces, (-drawn.angle * 180) / Math.PI);
      }
    }
    onProgress(wanted.length, wanted.length);
  });
}
