import type { LabelArt, Measure, Words } from './label-design';
import type { Ink } from './label-pdf';
import { placeOf, type Sheet } from './label-sheet';

const FAMILY = '"Helvetica Neue", Arial, system-ui, -apple-system, "Segoe UI", "Noto Sans TC", "Microsoft JhengHei", sans-serif';
const fontOf = (size: number, bold: boolean) => `${bold ? 700 : 400} ${size}px ${FAMILY}`;
/** 字存成多細的圖。 */
const DOTS_PER_MM = 600 / 25.4;

let ruler: CanvasRenderingContext2D | null | undefined;
/** 用大字量，才不會有四捨五入的誤差。 */
export const measureWords: Measure = (text, bold) => {
  ruler ??= document.createElement('canvas').getContext('2d');
  if (!ruler) return text.length * 0.6;
  ruler.font = fontOf(100, bold);
  return ruler.measureText(text).width / 100;
};

type Canvas2d = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** 單位要先換成公釐。小於 1 px 的字級有些瀏覽器會改掉，所以先放大再縮回來。 */
function drawWords(context: Canvas2d, words: readonly Words[]) {
  for (const { text, x, y, size, bold, align } of words) {
    context.save();
    context.translate(x, y);
    context.scale(size / 100, size / 100);
    context.font = fontOf(100, bold);
    context.textAlign = align;
    context.textBaseline = 'alphabetic';
    context.fillText(text, 0, 0);
    context.restore();
  }
}

/** 把同一行的字畫成只有黑與透明的圖。 */
export function inkWords(words: readonly Words[]): Ink | null {
  const edges = words.map(({ text, x, size, bold, align }) => {
    const wide = measureWords(text, bold) * size;
    const left = align === 'center' ? x - wide / 2 : x;
    return [left - size * 0.2, left + wide + size * 0.2] as const;
  });
  const tallest = Math.max(...words.map(({ size }) => size));
  const [x, y] = [Math.min(...edges.map(([left]) => left)), words[0]!.y - tallest * 1.1];
  const columns = Math.ceil((Math.max(...edges.map(([, right]) => right)) - x) * DOTS_PER_MM);
  const rows = Math.ceil(tallest * 1.5 * DOTS_PER_MM);
  const context = new OffscreenCanvas(columns, rows).getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('瀏覽器無法繪製圖片');
  context.scale(DOTS_PER_MM, DOTS_PER_MM);
  context.translate(-x, -y);
  drawWords(context, words);
  const { data } = context.getImageData(0, 0, columns, rows);
  const stride = Math.ceil(columns / 8);
  const bits = new Uint8Array(stride * rows).fill(255);
  let empty = true;
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      if (data[(row * columns + column) * 4 + 3]! < 128) continue;
      bits[row * stride + (column >> 3)]! &= ~(128 >> (column & 7));
      empty = false;
    }
  }
  return empty ? null : { bits, columns, rows, x, y, width: columns / DOTS_PER_MM, height: rows / DOTS_PER_MM };
}

export interface PageView { sheet: Sheet; arts: readonly LabelArt[]; order: readonly number[]; start: number; page: number; frame: boolean }

/** 預覽其中一頁。`scale` 是 1 公釐幾 px。 */
export function drawPage(canvas: HTMLCanvasElement, { sheet, arts, order, start, page, frame }: PageView, scale: number) {
  canvas.width = Math.round(sheet.paper.width * scale);
  canvas.height = Math.round(sheet.paper.height * scale);
  const context = canvas.getContext('2d');
  if (!context) return;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.scale(scale, scale);
  const cells = sheet.columns * sheet.rows;
  for (let cell = 0; cell < cells; cell++) {
    const { x, y } = placeOf(sheet, cell, 0);
    const kind = order[page * cells + cell - start];
    context.save();
    context.translate(x, y);
    if (cells > 1) {
      context.lineWidth = 0.4;
      context.strokeStyle = frame ? '#777' : '#ccd2da';
      context.strokeRect(0, 0, sheet.width, sheet.height);
    }
    if (kind !== undefined) {
      context.beginPath();
      context.rect(0, 0, sheet.width, sheet.height);
      context.clip();
      context.fillStyle = '#000';
      context.beginPath();
      for (const rect of arts[kind]!.rects) context.rect(rect.x, rect.y, rect.width, rect.height);
      context.fill();
      drawWords(context, arts[kind]!.words);
    } else if (page === 0 && cell < start) {
      context.fillStyle = '#eef1f5';
      context.fillRect(0, 0, sheet.width, sheet.height);
    }
    context.restore();
  }
}
