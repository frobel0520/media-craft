import { PDFDocument, PDFName, type PDFRef } from 'pdf-lib';
import type { LabelArt, Words } from './label-design';
import { placeOf, type Sheet } from './label-sheet';

const name = (value: string) => PDFName.of(value);
const MM = 72 / 25.4;
const round = (value: number) => Number(value.toFixed(4));

/** 畫好的字：只分有墨水和沒有墨水，每 8 點一個位元組，有墨水的是 0。 */
export interface Ink { bits: Uint8Array; columns: number; rows: number; x: number; y: number; width: number; height: number }
/** 把同一行的字畫成圖。瀏覽器裡的字型不能放進 PDF，所以存成很細的圖。 */
export type PaintWords = (words: readonly Words[]) => Ink | null;

export interface LabelSheetOptions {
  sheet: Sheet;
  arts: readonly LabelArt[];
  /** 依序印哪一種。 */
  order: readonly number[];
  /** 第一頁從第幾格開始，從 0 起算。 */
  start: number;
  /** 印出每一格的框線。 */
  frame: boolean;
  /** 印出來偏了多少，往反方向移回來。 */
  shift: { x: number; y: number };
  paint: PaintWords;
  fileName: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

/** 條碼是向量，放多大都銳利；同一種貼紙只存一份。 */
export async function makeLabelPdf({ sheet, arts, order, start, frame, shift, paint, fileName, onProgress, signal }: LabelSheetOptions): Promise<File> {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const { context } = pdf;
  const forms = new Map<number, PDFRef>();
  let rested = performance.now();

  function formOf(kind: number): PDFRef {
    const made = forms.get(kind);
    if (made) return made;
    const { rects, words } = arts[kind]!;
    const parts = ['0 g'];
    // 全部放在同一個路徑裡，相鄰的格子之間才不會出現細縫。
    if (rects.length) parts.push(rects.map(({ x, y, width, height }) => `${round(x)} ${round(y)} ${round(width)} ${round(height)} re`).join(' '), 'f');
    const images: Record<string, PDFRef> = {};
    for (const line of byLine(words)) {
      const ink = paint(line);
      if (!ink) continue;
      const key = `W${Object.keys(images).length}`;
      images[key] = context.register(context.flateStream(ink.bits, { Type: 'XObject', Subtype: 'Image', ImageMask: true, Width: ink.columns, Height: ink.rows, BitsPerComponent: 1 }));
      parts.push(`q ${round(ink.width)} 0 0 ${round(-ink.height)} ${round(ink.x)} ${round(ink.y + ink.height)} cm /${key} Do Q`);
    }
    const form = context.register(context.flateStream(parts.join('\n'), {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, sheet.width, sheet.height], Resources: { XObject: images },
    }));
    forms.set(kind, form);
    return form;
  }

  const pages: Array<{ content: string[]; used: Map<number, PDFRef> }> = [];
  for (const [index, kind] of order.entries()) {
    const { page, x, y } = placeOf(sheet, index, start);
    const { content, used } = pages[page] ??= { content: [], used: new Map() };
    used.set(kind, formOf(kind));
    content.push(`q 1 0 0 1 ${round(x)} ${round(y)} cm /L${kind} Do Q`);
    if (frame) content.push(`${round(x)} ${round(y)} ${sheet.width} ${sheet.height} re S`);
    if (performance.now() - rested < 40) continue;
    onProgress?.((100 * index) / order.length);
    await new Promise((resolve) => { setTimeout(resolve); });
    signal?.throwIfAborted();
    rested = performance.now();
  }
  for (const { content, used } of pages) {
    const page = pdf.addPage([sheet.paper.width * MM, sheet.paper.height * MM]);
    page.node.set(name('Resources'), context.obj({ XObject: Object.fromEntries([...used].map(([kind, form]) => [`L${kind}`, form])) }));
    // 換成公釐、左上角為原點，和預覽一樣。
    const place = `${round(MM)} 0 0 ${round(-MM)} ${round(shift.x * MM)} ${round((sheet.paper.height - shift.y) * MM)} cm`;
    page.node.set(name('Contents'), context.register(context.flateStream(['q', place, '0.1 w 0.6 G', ...content, 'Q'].join('\n'))));
  }
  // 請看 PDF 的軟體列印時不要縮放，貼紙才對得準。
  pdf.catalog.set(name('ViewerPreferences'), context.obj({ PrintScaling: 'None' }));
  const bytes = await pdf.save({ addDefaultPage: false, objectsPerTick: Infinity });
  return new File([new Uint8Array(bytes)], fileName, { type: 'application/pdf' });
}

/** 基線一樣高的字放在同一張圖。 */
function byLine(words: readonly Words[]): Words[][] {
  const lines = new Map<string, Words[]>();
  for (const word of words) {
    const key = word.y.toFixed(3);
    lines.set(key, [...lines.get(key) ?? [], word]);
  }
  return [...lines.values()];
}
