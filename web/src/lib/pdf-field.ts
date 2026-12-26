import {
  concatTransformationMatrix, decodePDFRawStream, drawObject, fill, PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFString,
  popGraphicsState, pushGraphicsState, rectangle, setFillingRgbColor, setLineWidth, setStrokingRgbColor, stroke, type PDFDocument, type PDFObject, type PDFPage, type PDFRef,
} from 'pdf-lib';
import type { Box } from './crop-box';
import { PdfProblem } from './pdf-problem';
import { appearanceOf, drawAppearance, inherited, shownRect } from './pdf-widgets';

const name = (value: string) => PDFName.of(value);

const textOf = (value: PDFObject | undefined): string => (value instanceof PDFString || value instanceof PDFHexString ? value.decodeText()
  : value instanceof PDFArray ? value.asArray().map((_, at) => textOf(value.lookup(at))).join('\n') : '');
const numberOf = (value: PDFObject | undefined) => (value instanceof PDFNumber ? value.asNumber() : 0);

/** 欄位裡的字要怎麼寫。 */
export interface FieldText {
  text: string;
  /** 單位是點；0 代表自動。 */
  size: number;
  /** 0 靠左、1 置中、2 靠右。 */
  align: number;
  multiline: boolean;
  /** 一格一個字時有幾格。 */
  cells: number;
  color: string;
  /** 欄位裡的字逆時針轉幾度。 */
  turn: number;
}
/** 把字畫成和欄位一樣大的透明 PNG。 */
export type FieldPainter = (field: FieldText, size: { width: number; height: number }) => Promise<Uint8Array>;

/** PDF 的顏色：1 個數字是灰階，3 個是 RGB，4 個是 CMYK。 */
function toRgb(channels: readonly number[]): [number, number, number] {
  const [a = 0, b = a, c = a, black = 0] = channels.map((value) => Math.min(1, Math.max(0, value || 0)));
  return channels.length === 4 ? [a, b, c].map((ink) => (1 - ink) * (1 - black)) as [number, number, number] : [a, b, c];
}

/** DA 是一小段 PDF 指令，例如「/Helv 12 Tf 0 0 1 rg」。 */
export function readStyle(source: string): { size: number; color: string } {
  const tokens = source.split(/\s+/);
  const before = (operator: string, count: number) => {
    const at = tokens.lastIndexOf(operator);
    return at < count ? null : tokens.slice(at - count, at).map(Number);
  };
  const channels = toRgb(before('rg', 3) ?? before('k', 4) ?? before('g', 1) ?? [0]);
  const color = `rgb(${channels.map((value) => Math.round(255 * value)).join(' ')})`;
  return { size: Math.abs(before('Tf', 1)?.[0] ?? 0) || 0, color };
}

/** 外觀裡有沒有字；讀不出來就當作有。 */
function hasText(look: PDFRef, document: PDFDocument): boolean {
  const stream = document.context.lookup(look);
  if (!(stream instanceof PDFRawStream)) return true;
  try {
    return /\bT[jJ]\b|['"]\s|\bDo\b/.test(new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode()));
  } catch {
    return true;
  }
}

/**
 * 有些程式只填內容，讓閱讀器打開時才產生欄位的樣子。直接固定的話，填好的字會不見，
 * 所以要自己寫上去。不用補時回傳 null。
 */
function missingText(widget: PDFDict, form: PDFDict | undefined, document: PDFDocument): FieldText | null {
  const kind = inherited(widget, 'FT');
  const flags = numberOf(inherited(widget, 'Ff'));
  const look = appearanceOf(widget);
  const looks = widget.lookup(name('MK'));
  const { size, color } = readStyle(textOf(inherited(widget, 'DA', form)));
  const turn = looks instanceof PDFDict ? numberOf(looks.lookup(name('R'))) : 0;
  const base = { size, color, turn, align: numberOf(inherited(widget, 'Q', form)), multiline: false, cells: 0 };
  if (kind === name('Btn')) {
    const state = widget.lookup(name('AS')) ?? inherited(widget, 'V');
    const isButton = Boolean(flags & (1 << 16));
    return look || isButton || !(state instanceof PDFName) || state === name('Off') || widget.lookup(name('AP')) instanceof PDFDict
      ? null : { ...base, text: '✓', size: 0, align: 1 };
  }
  if (kind !== name('Tx') && kind !== name('Ch')) return null;
  const value = textOf(inherited(widget, 'V')).replace(/\r\n?/g, '\n');
  if (!value.trim() || (look && hasText(look, document))) return null;
  const isPassword = kind === name('Tx') && Boolean(flags & (1 << 13));
  return {
    ...base, text: isPassword ? '•'.repeat(value.length) : value, multiline: kind === name('Tx') && Boolean(flags & (1 << 12)),
    cells: kind === name('Tx') && flags & (1 << 24) ? numberOf(inherited(widget, 'MaxLen')) : 0,
  };
}

const FAMILY = 'system-ui, -apple-system, "Segoe UI", "Noto Sans TC", sans-serif';
/** 每點幾個像素，約 288 DPI。 */
const SHARPNESS = 4;
const MAX_SIDE = 4000;
const PADDING = 2;
const LINE_HEIGHT = 1.15;

const paintField: FieldPainter = async ({ text, size, align, multiline, cells, color, turn }, { width, height }) => {
  if (typeof OffscreenCanvas === 'undefined') throw new PdfProblem('這個瀏覽器無法固定這份表單，請更新瀏覽器後再試');
  const scale = Math.min(SHARPNESS, MAX_SIDE / Math.max(width, height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  ctx.translate(width / 2, height / 2);
  ctx.rotate((-turn * Math.PI) / 180);
  const [across, down] = turn % 180 ? [height, width] : [width, height];
  ctx.translate(-across / 2, -down / 2);
  ctx.fillStyle = color;
  const measure = (line: string, font: number) => {
    ctx.font = `${font}px ${FAMILY}`;
    return ctx.measureText(line).width;
  };
  const room = Math.max(1, across - 2 * PADDING);
  /** 太長的行照寬度折開；中文可以斷在任何地方，英文盡量斷在空白。 */
  const wrap = (font: number) => text.split('\n').flatMap((line) => {
    if (!multiline) return [line];
    const lines: string[] = [];
    let current = '';
    for (const word of line.match(/[\x21-\x7e]+\s*|[^\x21-\x7e]/g) ?? ['']) {
      if (current && measure((current + word).trimEnd(), font) > room) {
        lines.push(current);
        current = '';
      }
      current += word;
    }
    return [...lines, current];
  });
  let font = size || Math.min(multiline ? 12 : 24, down * 0.7);
  let lines = wrap(font);
  while (!size && font > 4 && (lines.length * font * LINE_HEIGHT > down || Math.max(...lines.map((line) => measure(line, font))) > room)) {
    font *= 0.95;
    lines = wrap(font);
  }
  ctx.font = `${font}px ${FAMILY}`;
  ctx.textBaseline = 'middle';
  const top = multiline ? PADDING : (down - lines.length * font * LINE_HEIGHT) / 2;
  for (const [index, line] of lines.entries()) {
    const y = top + (index + 0.5) * font * LINE_HEIGHT;
    if (cells) {
      ctx.textAlign = 'center';
      for (const [at, letter] of [...line].entries()) ctx.fillText(letter, ((at + 0.5) * across) / cells, y);
      continue;
    }
    ctx.textAlign = (['left', 'center', 'right'] as const)[align] ?? 'left';
    ctx.fillText(line, align === 1 ? across / 2 : align === 2 ? across - PADDING : PADDING, y);
  }
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
};

async function writeField(page: PDFPage, field: FieldText, rect: Box, paint: FieldPainter) {
  const image = await page.doc.embedPng(await paint(field, rect));
  page.pushOperators(
    pushGraphicsState(), concatTransformationMatrix(rect.width, 0, 0, rect.height, rect.x, rect.y),
    drawObject(page.node.newXObject('Written', image.ref)), popGraphicsState(),
  );
}

/** 沒有存下外觀的欄位，照設定補上底色與外框。 */
function drawFrame(page: PDFPage, widget: PDFDict, rect: Box) {
  const [looks, border] = [widget.lookup(name('MK')), widget.lookup(name('BS'))];
  if (!(looks instanceof PDFDict)) return;
  const colorOf = (key: string) => {
    const value = looks.lookup(name(key));
    return value instanceof PDFArray && value.size() ? toRgb(value.asArray().map((_, at) => numberOf(value.lookup(at)))) : null;
  };
  const [fillColor, lineColor] = [colorOf('BG'), colorOf('BC')];
  const chosen = border instanceof PDFDict ? border.lookup(name('W')) : undefined;
  const line = chosen ? numberOf(chosen) : 1;
  page.pushOperators(pushGraphicsState());
  if (fillColor) page.pushOperators(setFillingRgbColor(...fillColor), rectangle(rect.x, rect.y, rect.width, rect.height), fill());
  if (lineColor && line) {
    page.pushOperators(setStrokingRgbColor(...lineColor), setLineWidth(line), rectangle(rect.x + line / 2, rect.y + line / 2, rect.width - line, rect.height - line), stroke());
  }
  page.pushOperators(popGraphicsState());
}

/** 有些舊軟體的欄位外觀沒有列出字型，要去整份表單的預設資源找。 */
function borrowFonts(look: PDFRef, form: PDFDict | undefined, { context }: PDFDocument) {
  const stream = context.lookup(look);
  const fonts = form?.lookup(name('DR'));
  if (!(stream instanceof PDFRawStream) || !(fonts instanceof PDFDict)) return;
  const own = stream.dict.lookup(name('Resources'));
  if (!(own instanceof PDFDict)) stream.dict.set(name('Resources'), form!.get(name('DR'))!);
  else if (!own.has(name('Font')) && fonts.has(name('Font'))) own.set(name('Font'), fonts.get(name('Font'))!);
}

export function formOf({ catalog }: PDFDocument): PDFDict | undefined {
  const form = catalog.lookup(name('AcroForm'));
  return form instanceof PDFDict ? form : undefined;
}

/** 把一個欄位畫成頁面的內容；隱藏的不畫。欄位本身留著，由呼叫端拿掉。 */
export async function fixField(page: PDFPage, widget: PDFDict, form: PDFDict | undefined, paint: FieldPainter = paintField) {
  const rect = shownRect(widget);
  if (!rect) return;
  const missing = missingText(widget, form, page.doc);
  const look = appearanceOf(widget);
  if (look) {
    borrowFonts(look, form, page.doc);
    drawAppearance(page, look, rect);
  } else drawFrame(page, widget, rect);
  if (missing && rect.width && rect.height) await writeField(page, missing, rect, paint);
}
